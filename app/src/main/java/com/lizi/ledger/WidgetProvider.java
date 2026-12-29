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

/** Home-screen widget: monthly balance/budget summary + one-tap add button. */
public class WidgetProvider extends AppWidgetProvider {
    static final String PREFS = "lizi_prefs";
    static final String KEY_SUMMARY = "widget_summary";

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
            int[] ids = mgr.getAppWidgetIds(new ComponentName(context, WidgetProvider.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews views = buildViews(context);
            for (int id : ids) mgr.updateAppWidget(id, views);
        } catch (Exception ignored) {}
    }

    static RemoteViews buildViews(Context context) {
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.widget_lizi);
        String ledger = "栗子记账";
        String month = "本月";
        String expense = "--";
        String income = "--";
        String balance = "--";
        String budgetLeft = "";
        try {
            SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_SUMMARY, "");
            if (raw != null && !raw.isEmpty()) {
                JSONObject o = new JSONObject(raw);
                ledger = clean(o.optString("ledger", "栗子记账"), 12, "栗子记账");
                month = clean(o.optString("month", "本月"), 6, "本月");
                expense = clean(o.optString("expense", "--"), 18, "--");
                income = clean(o.optString("income", "--"), 18, "--");
                balance = clean(o.optString("balance", "--"), 18, "--");
                budgetLeft = clean(o.optString("budgetLeft", ""), 20, "");
                String savedDate = clean(o.optString("date", ""), 10, "");
                String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
                if (!savedDate.isEmpty() && !savedDate.equals(today)
                        && (savedDate.length() < 7 || !savedDate.substring(0, 7).equals(today.substring(0, 7)))) {
                    month = "本月"; expense = "--"; income = "--"; balance = "--"; budgetLeft = "";
                }
            }
        } catch (Exception ignored) {}
        v.setTextViewText(R.id.widgetLedger, ledger);
        v.setTextViewText(R.id.widgetMonth, month);
        v.setTextViewText(R.id.widgetBalance, balance);
        v.setTextViewText(R.id.widgetExpense, "支出 " + expense);
        v.setTextViewText(R.id.widgetIncome, "收入 " + income);
        v.setTextViewText(R.id.widgetBudget, budgetLeft.isEmpty() ? "未设预算" : "预算剩 " + budgetLeft);

        Intent open = new Intent(context, MainActivity.class);
        open.setAction(MainActivity.ACTION_WIDGET_ADD);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                context,
                2001,
                open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Intent tpl = new Intent(context, MainActivity.class);
        tpl.setAction(MainActivity.ACTION_OPEN_TOOL);
        tpl.putExtra(MainActivity.EXTRA_TOOL, "templates");
        tpl.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tplPi = PendingIntent.getActivity(
                context,
                2002,
                tpl,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        v.setOnClickPendingIntent(R.id.widgetAddBtn, pi);
        v.setOnClickPendingIntent(R.id.widgetTplBtn, tplPi);
        v.setOnClickPendingIntent(R.id.widgetRoot, pi);
        return v;
    }

    private static String clean(String s, int max, String fallback) {
        String t = s == null ? "" : s.replace('\n', ' ').replace('\r', ' ').trim();
        if (t.length() > max) t = t.substring(0, max);
        return t.isEmpty() ? fallback : t;
    }
}