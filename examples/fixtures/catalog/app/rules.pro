-keepattributes SourceFile,LineNumberTable,RuntimeVisibleAnnotations
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
# long: 留住两个业务存储边界以做精确hook；名称仍混淆，不声称无keep规则的任意优化均可回链。
-keep,allowobfuscation class dev.androidreserve.catalog.StockStore { public void selectProduct(int); public java.lang.String updateInventory(int,int,java.lang.String); }
