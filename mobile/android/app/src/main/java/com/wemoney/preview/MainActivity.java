package com.wemoney.preview;

import android.content.Intent;
import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (isEmailReturn(getIntent())) WeNativeAuthPlugin.markEmailReturn();
        setIntent(localEntry());
        SplashScreen.installSplashScreen(this);
        // Capacitor debug logging otherwise emits bridge request/response data.
        // Keep the Android bridge on its default local assets; never enable inspection,
        // remote navigation or bridge logging for an app that transports session data.
        config = new CapConfig.Builder(this)
            .setLoggingEnabled(false)
            .setWebContentsDebuggingEnabled(false)
            .create();
        registerPlugin(AboutPlugin.class);
        registerPlugin(WeNativeAuthPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent incoming) {
        boolean returned = isEmailReturn(incoming);
        if (returned) WeNativeAuthPlugin.markEmailReturn();
        Intent safe = localEntry();
        setIntent(safe);
        // Do not forward any inbound URL, fragment, extras or query to the bridge.
        super.onNewIntent(safe);
        if (returned && getBridge() != null) {
            PluginHandle handle = getBridge().getPlugin(WeNativeAuthPlugin.NAME);
            if (handle != null && handle.getInstance() instanceof WeNativeAuthPlugin) {
                ((WeNativeAuthPlugin) handle.getInstance()).announceEmailReturn();
            }
        }
    }

    private boolean isEmailReturn(Intent intent) {
        return intent != null && Intent.ACTION_VIEW.equals(intent.getAction())
            && EmailReturn.matches(getPackageName(), intent.getDataString());
    }

    private Intent localEntry() {
        return new Intent(Intent.ACTION_MAIN).setClass(this, MainActivity.class);
    }
}
