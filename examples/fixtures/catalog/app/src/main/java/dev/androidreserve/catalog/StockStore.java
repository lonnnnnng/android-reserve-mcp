package dev.androidreserve.catalog;
import android.content.Context;
import android.content.SharedPreferences;

public final class StockStore {
    private final SharedPreferences preferences;
    StockStore(Context context) { preferences = context.getSharedPreferences("catalog", Context.MODE_PRIVATE); }
    public void selectProduct(int sku) {
        // long: 用户选中的商品写入本地偏好，页面切换之外仍有实际的Java业务状态变化。
        preferences.edit().putInt("lastSelectedSku", sku).apply();
    }
    public void updateInventory(int sku, int stock) {
        if (sku <= 0 || stock < 0) throw new IllegalArgumentException("Invalid inventory");
        // long: 仅缓存已成功返回的库存，失败和重试中的响应不能覆盖上次有效结果。
        preferences.edit().putInt("stock_" + sku, stock).apply();
    }
}
