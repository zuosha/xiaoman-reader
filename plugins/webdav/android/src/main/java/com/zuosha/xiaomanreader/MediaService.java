package com.zuosha.xiaomanreader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;

// 听书前台服务 + MediaSession：下拉通知栏和锁屏都有系统媒体控件，
// 切后台、退出书籍时进程不被杀，播放继续。
public class MediaService extends Service {
    public static final String ACTION_UPDATE = "com.zuosha.xiaomanreader.MEDIA_UPDATE";
    public static final String ACTION_STOP = "com.zuosha.xiaomanreader.MEDIA_STOP";
    public static final String ACTION_CMD = "com.zuosha.xiaomanreader.MEDIA_CMD";
    private static final String CHANNEL = "tts_playback";
    private static final int NOTIF_ID = 4201;

    public interface CommandListener { void onCommand(String cmd); }
    public static volatile CommandListener listener;

    private MediaSession session;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        session = new MediaSession(this, "XiaomanReaderTts");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { dispatch("toggle"); }
            @Override public void onPause() { dispatch("toggle"); }
            @Override public void onSkipToNext() { dispatch("next"); }
            @Override public void onSkipToPrevious() { dispatch("prev"); }
            @Override public void onStop() { dispatch("stop"); }
        });
        session.setActive(true);
    }

    private void dispatch(String cmd) {
        CommandListener l = listener;
        if (l != null) l.onCommand(cmd);
        if ("stop".equals(cmd)) {
            stopForeground(true);
            stopSelf();
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_STICKY;
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            if (session != null) session.setActive(false);
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CMD.equals(action)) {
            String cmd = intent.getStringExtra("cmd");
            if (cmd != null) dispatch(cmd);
            return START_STICKY;
        }
        String title = intent.getStringExtra("title");
        String text = intent.getStringExtra("text");
        boolean playing = intent.getBooleanExtra("playing", true);
        updateSession(title, text, playing);
        Notification n = buildNotification(title, text, playing);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Exception e) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, n);
        }
        return START_STICKY;
    }

    private void updateSession(String title, String text, boolean playing) {
        if (session == null) return;
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title == null ? "小满阅读器听书" : title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, text == null ? "" : text)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "小满阅读器")
                .build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_STOP;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        0, playing ? 1f : 0f, SystemClock.elapsedRealtime())
                .build());
        session.setActive(true);
    }

    private PendingIntent cmdIntent(String cmd, int code) {
        Intent i = new Intent(this, MediaService.class);
        i.setAction(ACTION_CMD);
        i.putExtra("cmd", cmd);
        return PendingIntent.getService(this, code, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification buildNotification(String title, String text, boolean playing) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "听书播放", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent contentIntent = open == null ? null : PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        b.setContentTitle(title == null || title.isEmpty() ? "小满阅读器听书" : title)
                .setContentText(text == null ? "" : text)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC);
        if (contentIntent != null) b.setContentIntent(contentIntent);
        b.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_previous, "上一章", cmdIntent("prev", 1)).build());
        b.addAction(new Notification.Action.Builder(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放", cmdIntent("toggle", 2)).build());
        b.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_next, "下一章", cmdIntent("next", 3)).build());
        b.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_menu_close_clear_cancel, "关闭", cmdIntent("stop", 4)).build());
        Notification.MediaStyle style = new Notification.MediaStyle()
                .setShowActionsInCompactView(0, 1, 2);
        if (session != null) style.setMediaSession(session.getSessionToken());
        b.setStyle(style);
        return b.build();
    }

    @Override public void onDestroy() {
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        super.onDestroy();
    }
}
