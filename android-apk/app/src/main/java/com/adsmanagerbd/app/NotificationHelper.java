package com.adsmanagerbd.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

public final class NotificationHelper {

    public static final String CHANNEL_ID = "ads_hisab_alerts";
    private static final String PREFS_NAME = "ads_hisab_native_push";
    private static final String KEY_BASE_URL = "base_url";
    private static final String KEY_AUTH_TOKEN = "auth_token";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_LAST_TS = "last_ts";
    private static final int JOB_ID = 8218;

    private NotificationHelper() {}

    public static boolean hasPermission(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    public static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing != null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Ads হিসাব অ্যালার্ট",
                    NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("পেমেন্ট, বাজেট, চ্যাট ও Meta অ্যাড স্ট্যাটাস নোটিফিকেশন");
            ch.enableVibration(true);
            ch.enableLights(true);
            nm.createNotificationChannel(ch);
        }
    }

    public static void showNotification(Context ctx, String title, String body, String tag) {
        if (!hasPermission(ctx)) return;
        ensureChannel(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(ctx, 1, openIntent, piFlags);

        String safeTitle = (title == null || title.trim().isEmpty()) ? "Ads হিসাব ম্যানেজার Pro" : title.trim();
        String safeBody = body == null ? "" : body.trim();

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx)
                        .setPriority(Notification.PRIORITY_HIGH)
                        .setDefaults(Notification.DEFAULT_ALL);

        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setStyle(new Notification.BigTextStyle().bigText(safeBody))
                .setContentIntent(pi)
                .setAutoCancel(true);

        int notifId = (tag != null && !tag.trim().isEmpty())
                ? (tag.trim().hashCode() & 0x7fffffff)
                : ((int) (System.currentTimeMillis() & 0x7fffffff));
        if (notifId == 0) notifId = 1001;
        nm.notify(notifId, builder.build());
    }

    public static void saveConfig(Context ctx, String baseUrl, String authToken, boolean enabled) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = sp.edit();
        if (baseUrl != null && baseUrl.startsWith("https://")) {
            String clean = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
            ed.putString(KEY_BASE_URL, clean);
        }
        if (authToken != null) {
            ed.putString(KEY_AUTH_TOKEN, authToken.trim());
        }
        ed.putBoolean(KEY_ENABLED, enabled);
        if (sp.getLong(KEY_LAST_TS, 0L) <= 0L) {
            ed.putLong(KEY_LAST_TS, System.currentTimeMillis() - 10000L);
        }
        ed.apply();

        if (enabled && authToken != null && !authToken.trim().isEmpty()) {
            scheduleBackgroundPolling(ctx);
        } else {
            cancelBackgroundPolling(ctx);
        }
    }

    public static void clearConfig(Context ctx) {
        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_AUTH_TOKEN)
                .putBoolean(KEY_ENABLED, false)
                .apply();
        cancelBackgroundPolling(ctx);
    }

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void scheduleBackgroundPolling(Context ctx) {
        JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        for (JobInfo j : js.getAllPendingJobs()) {
            if (j.getId() == JOB_ID) return;
        }
        ComponentName cn = new ComponentName(ctx, NotificationPollJobService.class);
        JobInfo.Builder b = new JobInfo.Builder(JOB_ID, cn)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15L * 60L * 1000L)
                .setPersisted(true);
        js.schedule(b.build());
    }

    public static void cancelBackgroundPolling(Context ctx) {
        JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js != null) js.cancel(JOB_ID);
    }
}
