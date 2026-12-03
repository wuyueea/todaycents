package io.github.wuyueea.todaycents;

import android.os.SystemClock;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.inputmethod.InputMethodManager;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Explicit IME transitions for the quick-entry sheet and its system date dialog. */
@CapacitorPlugin(name = "QuickEntryIme")
public class QuickEntryImePlugin extends Plugin {
    private boolean waitingForDate;
    private boolean dateTookFocus;
    private int request;
    private final ViewTreeObserver.OnWindowFocusChangeListener dateFocus = focused -> {
        if (!waitingForDate) return;
        if (!focused) dateTookFocus = true;
        else if (dateTookFocus) {
            waitingForDate = false;
            notifyListeners("dateClosed", null);
        }
    };

    @Override
    public void load() {
        getBridge().getWebView().getViewTreeObserver().addOnWindowFocusChangeListener(dateFocus);
    }

    @Override
    protected void handleOnDestroy() {
        ViewTreeObserver observer = getBridge().getWebView().getViewTreeObserver();
        if (observer.isAlive()) observer.removeOnWindowFocusChangeListener(dateFocus);
    }

    @PluginMethod
    public void setMode(PluginCall call) {
        String mode = call.getString("mode", "hide");
        getActivity().runOnUiThread(() -> {
            View webView = getBridge().getWebView();
            int current = ++request;
            waitingForDate = mode.equals("date");
            dateTookFocus = waitingForDate && !webView.hasWindowFocus();
            var insets = WindowCompat.getInsetsController(getActivity().getWindow(), webView);
            if (mode.equals("show")) {
                if (webView.hasWindowFocus() && webView.hasFocus()) {
                    insets.show(WindowInsetsCompat.Type.ime());
                    webView.postDelayed(() -> retryInputConnection(webView, current), 280);
                }
            } else {
                insets.hide(WindowInsetsCompat.Type.ime());
                if (mode.equals("hideForAmount")) {
                    long deadline = SystemClock.uptimeMillis() + 600;
                    // The IME can report hidden before the WebView returns to full height.
                    webView.postDelayed(() -> awaitImeHidden(webView, current, deadline, call), 150);
                    return;
                }
            }
            call.resolve();
        });
    }

    private static boolean imeVisible(View webView) {
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(webView);
        return insets != null && insets.isVisible(WindowInsetsCompat.Type.ime());
    }

    private void awaitImeHidden(View webView, int current, long deadline, PluginCall call) {
        if (request != current || !webView.hasWindowFocus() || !imeVisible(webView) || SystemClock.uptimeMillis() >= deadline) {
            call.resolve();
            return;
        }
        webView.postDelayed(() -> awaitImeHidden(webView, current, deadline, call), 30);
    }

    private void retryInputConnection(View webView, int current) {
        if (request != current || !webView.hasWindowFocus() || !webView.hasFocus() || !webView.onCheckIsTextEditor()) return;
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(webView);
        if (insets == null || insets.getInsets(WindowInsetsCompat.Type.ime()).bottom > 0) return;
        InputMethodManager ime = getActivity().getSystemService(InputMethodManager.class);
        if (ime == null) return;
        // Some implementations accept show() before the new WebView editor has a usable connection.
        ime.restartInput(webView);
        ime.showSoftInput(webView, 0);
    }
}
