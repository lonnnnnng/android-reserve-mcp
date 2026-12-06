package dev.androidreserve.catalog;
import android.app.Activity;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public final class MainActivity extends Activity {
    private WebView web;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        // long: 仅自有验收App主动开放调试；正式MCP不会替第三方APK打开调试。
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setPadding(0, 80, 0, 60);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new CatalogBridge(new StockStore(this)), "CatalogNative");
        setContentView(web);
        web.loadUrl("http://127.0.0.1:18765/");
    }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
    static final class CatalogBridge {
        private final StockStore store;
        CatalogBridge(StockStore store) { this.store = store; }
        @JavascriptInterface public void selectProduct(int sku) { store.selectProduct(sku); }
        @JavascriptInterface public String updateInventory(int sku, int stock, String requestId) { return store.updateInventory(sku, stock, requestId); }
    }
}
