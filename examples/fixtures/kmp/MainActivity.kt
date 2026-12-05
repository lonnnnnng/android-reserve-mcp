package owned.kmp.app

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import owned.kmp.OrderInput
import owned.kmp.calculateTotal

class MainActivity : Activity() {
    private lateinit var result: TextView
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        result = TextView(this).apply { text = "KMP_ORDER_READY" }
        val button = Button(this).apply {
            text = "Calculate owned order"
            setOnClickListener { submit(OrderInput("owned-sku", 2, 1250, 200)) }
        }
        setContentView(LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; addView(result); addView(button) })
    }
    fun submit(input: OrderInput) {
        // long: 共享业务在工作线程计算，UI回执携带原请求对象，不能用时间接近代替异步身份。
        Thread {
            val total = calculateTotal(input)
            runOnUiThread { rendered(input, total) }
        }.start()
    }
    fun rendered(input: OrderInput, total: Int) {
        result.text = "KMP_ORDER:${input.sku}:$total"
        android.util.Log.i("KmpOwned", result.text.toString())
    }
}
