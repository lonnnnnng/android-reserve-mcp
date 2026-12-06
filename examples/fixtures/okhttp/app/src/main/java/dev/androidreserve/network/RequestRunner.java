package dev.androidreserve.network;
import okhttp3.Call;
public final class RequestRunner {
    private final ResultCallback callback;
    RequestRunner(ResultCallback callback){this.callback=callback;}
    public void submit(Call call){
        // long: 同一个Call只提交一次，回调携带原Call对象，避免使用URL或时间猜测异步归属。
        call.enqueue(callback);
    }
}
