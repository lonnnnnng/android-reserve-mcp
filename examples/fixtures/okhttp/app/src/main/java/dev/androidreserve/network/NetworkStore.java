package dev.androidreserve.network;
import android.app.Activity;
import android.widget.TextView;
public final class NetworkStore {
    private final Activity activity;
    private final TextView status;
    NetworkStore(Activity activity,TextView status){this.activity=activity;this.status=status;}
    public void applyResult(int code,String requestId,String result){
        // long: 业务接收发生在回调线程，界面更新另投递主线程；观测仅声明前者同调用关系。
        String text="code="+code+" request="+requestId+" result="+result;
        activity.runOnUiThread(()->status.setText(text));
    }
}
