package dev.androidreserve.catalog;
import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;

public final class StockStore {
    private final SharedPreferences preferences;
    StockStore(Context context) { preferences = context.getSharedPreferences("catalog", Context.MODE_PRIVATE); }
    public void selectProduct(int sku) {
        // long: 用户选中的商品写入本地偏好，页面切换之外仍有实际的Java业务状态变化。
        preferences.edit().putInt("lastSelectedSku", sku).apply();
    }
    public String updateInventory(int sku, int stock, String requestId) {
        if (sku <= 0 || stock < 0 || requestId == null || !requestId.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")) throw new IllegalArgumentException("Invalid inventory identity");
        try {
            String receipt = new JSONObject().put("sku", sku).put("stock", stock).put("requestId", requestId).toString();
            // long: 库存和HTTP来源一起进入缓存；页面只展示本次缓存的回执，apply正常返回不代表磁盘已持久化。
            preferences.edit().putInt("stock_" + sku, stock).putString("receipt_" + sku, receipt).apply();
            return preferences.getString("receipt_" + sku, null);
        } catch (JSONException error) { throw new IllegalStateException("Inventory receipt failed", error); }
    }
}
