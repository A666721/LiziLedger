package com.lizi.ledger;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/** Stores pending local reminders and schedules them with AlarmManager. */
final class ReminderScheduler {
    static final String PREFS = "lizi_prefs";
    static final String KEY_REMINDERS = "reminders_v1";
    private static final Object LOCK = new Object();

    private ReminderScheduler() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject load(Context c) {
        String raw = prefs(c).getString(KEY_REMINDERS, "");
        if (raw == null || raw.isEmpty()) return new JSONObject();
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void store(Context c, JSONObject o) {
        prefs(c).edit().putString(KEY_REMINDERS, o.toString()).apply();
    }

    static void schedule(Context c, String id, long triggerAt, String title, String message) {
        if (c == null || id == null || id.isEmpty()) return;
        Context app = c.getApplicationContext();
        long now = System.currentTimeMillis();
        long at = triggerAt <= now + 500 ? now + 1000 : triggerAt;
        String t = title == null ? "" : title;
        String m = message == null ? "" : message;
        synchronized (LOCK) {
            JSONObject map = load(app);
            // 已存提醒数量上限：正常最多约 160 条，512 挡异常堆积；
            // 已存在的 id 更新不受影响。
            if (!map.has(id) && map.length() >= 512) return;
            try {
                JSONObject item = new JSONObject();
                item.put("triggerAt", at);
                item.put("title", t);
                item.put("message", m);
                map.put(id, item);
                store(app, map);
            } catch (Exception ignored) {}
        }
        scheduleAlarm(app, id, at, t, m);
    }

    private static void scheduleAlarm(Context c, String id, long at, String title, String message) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pendingIntent(c, id, title, message, PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                }
            } else {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Exception e) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (Exception ignored) {}
        }
    }

    private static PendingIntent pendingIntent(Context c, String id, String title, String message, int flags) {
        Intent i = new Intent(c, ReminderReceiver.class);
        i.setAction("com.lizi.ledger.REMINDER:" + id);
        i.putExtra("id", id);
        i.putExtra("title", title == null ? "" : title);
        i.putExtra("message", message == null ? "" : message);
        return PendingIntent.getBroadcast(
                c,
                id.hashCode(),
                i,
                flags | PendingIntent.FLAG_IMMUTABLE
        );
    }

    static void cancelPrefix(Context c, String prefix) {
        if (c == null || prefix == null || prefix.isEmpty()) return;
        Context app = c.getApplicationContext();
        List<String> ids = new ArrayList<>();
        synchronized (LOCK) {
            JSONObject map = load(app);
            Iterator<String> it = map.keys();
            while (it.hasNext()) {
                String k = it.next();
                if (k.startsWith(prefix)) ids.add(k);
            }
            for (String k : ids) map.remove(k);
            if (!ids.isEmpty()) store(app, map);
        }
        AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
        for (String id : ids) {
            PendingIntent pi = pendingIntent(app, id, "", "", PendingIntent.FLAG_NO_CREATE);
            if (pi != null) {
                if (am != null) {
                    try { am.cancel(pi); } catch (Exception ignored) {}
                }
                try { pi.cancel(); } catch (Exception ignored) {}
            }
        }
    }

    static void remove(Context c, String id) {
        if (c == null || id == null || id.isEmpty()) return;
        Context app = c.getApplicationContext();
        synchronized (LOCK) {
            JSONObject map = load(app);
            if (map.has(id)) {
                map.remove(id);
                store(app, map);
            }
        }
    }

    static void rescheduleAll(Context c) {
        if (c == null) return;
        Context app = c.getApplicationContext();
        JSONObject map;
        List<String> ids = new ArrayList<>();
        synchronized (LOCK) {
            map = load(app);
            Iterator<String> it = map.keys();
            while (it.hasNext()) ids.add(it.next());
        }
        long now = System.currentTimeMillis();
        for (String id : ids) {
            JSONObject o = map.optJSONObject(id);
            if (o == null) {
                remove(app, id);
                continue;
            }
            long at = o.optLong("triggerAt", 0);
            // 已过期提醒不重排、不重发：只恢复未来的闹钟
            if (at <= now) {
                remove(app, id);
                continue;
            }
            String title = o.optString("title", "");
            String message = o.optString("message", "");
            scheduleAlarm(app, id, Math.max(at, now + 1000), title, message);
        }
    }
}