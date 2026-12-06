package dev.androidreserve.network;
import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.net.Proxy;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;

public final class MainActivity extends Activity {
    private OkHttpClient client;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setPadding(32,120,32,32);
        TextView status = new TextView(this); status.setText("选择请求场景"); status.setTextSize(22);
        NetworkStore store = new NetworkStore(this,status);
        // long: 自有服务使用直连与有界期限，连接失败不通过代理或自动重试改写成另一请求。
        client = new OkHttpClient.Builder().proxy(Proxy.NO_PROXY).retryOnConnectionFailure(false).callTimeout(5,TimeUnit.SECONDS).build();
        RequestRunner runner = new RequestRunner(new ResultCallback(store));
        String[] labels = {"HTTP 200","HTTP 503","CONNECTION FAILURE"};
        String[] urls = {"http://127.0.0.1:18766/ok","http://127.0.0.1:18766/unavailable","http://127.0.0.1:18767/failure"};
        for(int i=0;i<labels.length;i++){ final String url=urls[i]; Button button=new Button(this);button.setText(labels[i]);button.setOnClickListener(view->runner.submit(client.newCall(new Request.Builder().url(url).build())));layout.addView(button); }
        layout.addView(status);setContentView(layout);
    }
    @Override protected void onDestroy(){if(client!=null){client.dispatcher().cancelAll();client.connectionPool().evictAll();client.dispatcher().executorService().shutdown();}super.onDestroy();}
}
