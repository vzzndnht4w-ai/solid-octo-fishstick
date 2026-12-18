package com.wemoney.preview;

import android.content.Intent;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WeAbout")
public final class AboutPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            // Fixed destination only; never carry WebView/account data into this screen.
            getActivity().startActivity(new Intent(getActivity(), AboutActivity.class));
            call.resolve();
        });
    }
}
