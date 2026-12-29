package com.lizi.ledger;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

import org.json.JSONObject;

/** Home-screen widget: monthly budget progress + today's spend summary. */
public class BudgetWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        if (context == null || appWidgetManager == null || appWidgetIds == null) return;
        RemoteViews views = buildViews(context);
        for (int id : appWidgetIds) {
            try { appWidgetManager.updateAppWidget(id, views); } catch (Exception ignored) {}
        }
    }

    static void updateAllWidgets(Context context) {
        if (context == null) return;
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(context);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(context, BudgetWidgetProvider.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews views = buildViews(context);
            for (int id : ids) mgr.updateAppWidget(id, views);
        } catch (Exception ignored) {}
    }

    static RemoteViews buildViews(Context context) {
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.widget_budget_lizi);
        String ledger = "栗子记账";
        String month = "本月";
        String left = "未设预算";
        String used = "设置月预算后显示进度";
        String today = "今日 --";
        int pct = 0;
        try {
            SharedPreferences sp = context.getSharedPreferences(WidgetProvider.PREFS, Context.MODE_PRIVATE);
            String raw = sp.getString(WidgetProvider.KEY_SUMMARY, "");
            if (raw != null && !raw.isEmpty()) {
                JSONObject o = new JSONObject(raw);
                ledger = clean(o.optString("ledger", "栗子记账"), 12, "栗子记账");
                month = clean(o.optString("month", "本月"), 6, "本月");
                left = clean(o.optString("budgetLeft", ""), 20, "");
                if (left.isEmpty()) left = "未设预算";
                used = clean(o.optString("budgetUsed", ""), 30, "设置月预算后显示进度");
                today = clean(o.optString("todaySummary", ""), 30, "今日 --");
                pct = o.optInt("budgetPct", 0);
                if (pct < 0) pct = 0;
                if (pct > 100) pct = 100;
                String savedDate = clean(o.optString("date", ""), 10, "");
                String nowDate = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
                if (!savedDate.isEmpty() && !savedDate.equals(nowDate)) {
                    if (savedDate.length() < 7 || !savedDate.substring(0, 7).equals(nowDate.substring(0, 7))) {
                        month = "本月"; left = "未设预算"; used = "打开应用刷新"; pct = 0;
                    }
                    today = "今日 --";
                }
            }
        } catch (Exception ignored) {}
        v.setTextViewText(R.id.bwidgetLedger, ledger);
        v.setTextViewText(R.id.bwidgetMonth, month);
        v.setTextViewText(R.id.bwidgetLeft, left);
        v.setTextViewText(R.id.bwidgetUsed, used);
        v.setTextViewText(R.id.bwidgetToday, today);
        v.setProgressBar(R.id.bwidgetBar, 100, pct, false);
        try {
            v.setTextColor(R.id.bwidgetLeft, pct >= 100 ? 0xFFE5484D : 0xFF2E3440);
        } catch (Exception ignored) {}

        Intent open = new Intent(context, MainActivity.class);
        open.setAction(MainActivity.ACTION_OPEN_TOOL);
        open.putExtra(MainActivity.EXTRA_TOOL, "alerts");
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                context, 2101, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.bwidgetRoot, pi);

        Intent add = new Intent(context, MainActivity.class);
        add.setAction(MainActivity.ACTION_WIDGET_ADD);
        add.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent addPi = PendingIntent.getActivity(
                context, 2102, add,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.bwidgetAddBtn, addPi);
        return v;
    }

    private static String clean(String s, int max, String fallback) {
        String t = s == null ? "" : s.replace('\n', ' ').replace('\r', ' ').trim();
        if (t.length() > max) t = t.substring(0, max);
        return t.isEmpty() ? fallback : t;
    }
}
