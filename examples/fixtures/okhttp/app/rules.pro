# long: 固定自有业务边界便于核对Call对象回调；不把保留方法的样本外推为任意优化App。
-keep class dev.androidreserve.network.RequestRunner { *; }
-keep class dev.androidreserve.network.ResultCallback { *; }
-keep class dev.androidreserve.network.NetworkStore { *; }
-keep class okhttp3.** { *; }
-keep class okio.** { *; }
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
