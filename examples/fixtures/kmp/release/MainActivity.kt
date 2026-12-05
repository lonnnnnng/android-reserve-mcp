package owned.kmp.app

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.coroutines.*
import owned.kmp.*

class MainActivity : Activity() {
    private lateinit var result: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val gateway = object : PriceGateway {
        override suspend fun unitPrice(sku: String): Int = suspendCoroutine { continuation ->
            handler.postDelayed({ continuation.resume(1250) }, 100)
        }
        override suspend fun discount(sku: String): Int = suspendCoroutine { continuation ->
            handler.postDelayed({ continuation.resume(200) }, 100)
        }
    }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        result = TextView(this).apply { text = "KMP_RELEASE_READY" }
        val button = Button(this).apply {
            text = "Calculate release order"
            setOnClickListener { submit(OrderInput("owned-release-sku", 2)) }
        }
        setContentView(LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; addView(result); addView(button) })
    }
    fun submit(input: OrderInput) {
        // long: 在工作线程启动、由Android消息队列恢复两次，最终回执仍携带同一订单对象。
        Thread {
            suspend { quote(input, gateway) }.startCoroutine(object : Continuation<Int> {
                override val context = EmptyCoroutineContext
                override fun resumeWith(value: Result<Int>) {
                    runOnUiThread { rendered(input, value.getOrThrow()) }
                }
            })
        }.start()
    }
    fun rendered(input: OrderInput, total: Int) {
        result.text = "KMP_RELEASE:${input.sku}:$total"
        android.util.Log.i("KmpOwned", result.text.toString())
    }
    override fun onDestroy() { handler.removeCallbacksAndMessages(null); super.onDestroy() }
}
