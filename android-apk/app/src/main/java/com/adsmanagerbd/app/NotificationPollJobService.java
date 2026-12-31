package com.adsmanagerbd.app;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class NotificationPollJobService extends JobService {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile boolean cancelled = false;

    @Override
    public boolean onStartJob(JobParameters params) {
        cancelled = false;
        executor.execute(() -> {
            try {
                pollOnce();
            } finally {
                jobFinished(params, false);
            }
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        cancelled = true;
        return true;
    }

    private void pollOnce() {
        if (cancelled || !NotificationHelper.hasPermission(this)) return;
        SharedPreferences sp = NotificationHelper.prefs(this);
        boolean enabled = sp.getBoolean("enabled", false);
        String baseUrl = sp.getString("base_url", "");
        String token = sp.getString("auth_token", "");
        long lastTs = sp.getLong("last_ts", 0L);

        if (!enabled || baseUrl == null || !baseUrl.startsWith("https://") || token == null || token.trim().isEmpty()) {
            return;
        }
        if (lastTs <= 0L) {
            lastTs = System.currentTimeMillis() - 3600000L;
        }

        HttpURLConnection conn = null;
        try {
            String endpoint = baseUrl + "/api/push/pending?since=" + lastTs;
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Authorization", "Bearer " + token.trim());
            conn.setRequestProperty("Accept", "application/json");

            int code = conn.getResponseCode();
            if (code == 401 || code == 403) {
                return;
            }
            if (code < 200 || code >= 300) {
                return;
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            JSONObject json = new JSONObject(sb.toString());
            if (!json.optBoolean("ok", false)) return;

            JSONArray alerts = json.optJSONArray("alerts");
            long maxTs = lastTs;
            if (alerts != null) {
                for (int i = 0; i < alerts.length(); i++) {
                    if (cancelled) break;
                    JSONObject item = alerts.optJSONObject(i);
                    if (item == null) continue;
                    String title = item.optString("title", "Ads হিসাব ম্যানেজার Pro");
                    String body = item.optString("body", "");
                    String tag = item.optString("tag", item.optString("id", "ads-hisab-alert"));
                    long ts = item.optLong("ts", 0L);
                    if (ts > maxTs) maxTs = ts;
                    if (!body.isEmpty()) {
                        NotificationHelper.showNotification(this, title, body, tag);
                    }
                }
            }
            long serverTime = json.optLong("serverTime", 0L);
            if (serverTime > maxTs) maxTs = serverTime;
            if (maxTs > lastTs) {
                sp.edit().putLong("last_ts", maxTs).apply();
            }
        } catch (Exception ignored) {
            // Silent retry on next scheduled run
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
