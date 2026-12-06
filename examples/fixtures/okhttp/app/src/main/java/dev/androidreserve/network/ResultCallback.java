package dev.androidreserve.network;
import java.io.IOException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Response;
public final class ResultCallback implements Callback {
    private final NetworkStore store;
    ResultCallback(NetworkStore store){this.store=store;}
    @Override public void onResponse(Call call,Response response) throws IOException {
        // long: HTTP503也收到正常HTTP响应；传输失败才走onFailure，业务层保留两种不同结果。
        try(Response owned=response){store.applyResult(owned.code(),owned.header("X-Request-ID",""),owned.body()==null?"":owned.body().string());}
    }
    @Override public void onFailure(Call call,IOException error){store.applyResult(-1,"",error.getClass().getName());}
}
