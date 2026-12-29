package com.lizi.ledger;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

/** Shows local budget and recurring-bookkeeping reminders. */
public class ReminderReceiver extends BroadcastReceiver {
    static final String CHANNEL_ID = "lizi_reminders";

    static void ensureChannel(Context context) {
        if (context == null) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "记账提醒", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("预算超支与周期记账提醒");
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
    }

    static boolean canNotify(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.areNotificationsEnabled();
    }

    static String toolForId(String id) {
        if (id == null) return "";
        if (id.startsWith("lizi_budget") || id.startsWith("budget:")) return "alerts";
        if (id.startsWith("rec:") || id.startsWith("lizi_rec")) return "recurring";
        if (id.startsWith("daily:") || id.startsWith("lizi_daily")) return "add";
        return "";
    }

    static String safeText(String s, int max) {
        String t = s == null ? "" : s.replace('\n', ' ').replace('\r', ' ').trim();
        if (t.length() > max) t = t.substring(0, max);
        return t;
    }

    static void showNotification(Context context, String id, String title, String message, String tool) {
        if (context == null) return;
        Context app = context.getApplicationContext();
        ensureChannel(app);
        if (!canNotify(app)) return;
        NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        String key = (id == null || id.isEmpty()) ? "lizi_notice" : id;
        String t = safeText(title, 60);
        String m = safeText(message, 240);
        if (t.isEmpty()) t = "记账提醒";
        Intent open = new Intent(app, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (tool != null && !tool.isEmpty()) {
            open.setAction(MainActivity.ACTION_OPEN_TOOL);
            open.putExtra(MainActivity.EXTRA_TOOL, tool);
        } else {
            open.setAction(MainActivity.ACTION_OPEN_APP);
        }
        PendingIntent pi = PendingIntent.getActivity(
                app,
                key.hashCode(),
                open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        try {
            Notification.Builder b = new Notification.Builder(app, CHANNEL_ID);
            b.setSmallIcon(R.drawable.ic_stat_lizi)
                    .setContentTitle(t)
                    .setContentText(m)
                    .setStyle(new Notification.BigTextStyle().bigText(m))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(key.hashCode(), b.build());
        } catch (Exception ignored) {}
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String id = intent.getStringExtra("id");
        if (id == null || id.isEmpty()) id = "reminder";
        ReminderScheduler.remove(context, id);
        String title = intent.getStringExtra("title");
        String message = intent.getStringExtra("message");
        showNotification(context, id, title, message, toolForId(id));
    }
}