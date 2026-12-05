package dev.androidreserve.compose

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.*
import androidx.compose.runtime.*
import kotlinx.coroutines.delay
import java.util.UUID

class MainActivity : ComponentActivity() {
    private val counter = OwnedCounter()
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { MaterialTheme { counter.Content() } }
    }
}

class OwnedState(val name: String, initial: String) {
    private var value by mutableStateOf(initial)
    fun read(): String = value
    // long: 写入与提交使用同一状态包装对象；观测器用JNI receiver身份核对，不能仅靠相同数值配对。
    fun write(operationId: String, next: String) { value = next; marker("write", operationId, "", next) }
    fun rendered(operationId: String, current: String) { marker("render", operationId, "", current) }
    fun coroutineStarted(operationId: String, coroutineId: String, current: String) { marker("coroutine-start", operationId, coroutineId, current) }
    fun coroutineCompleted(operationId: String, coroutineId: String, current: String) { marker("coroutine-complete", operationId, coroutineId, current) }
    fun marker(phase: String, operationId: String, coroutineId: String, current: String) {
        android.util.Log.i("ReserveCompose", "$phase:$name:$operationId:$coroutineId:$current")
    }
}

class OwnedCounter {
    private val counter = OwnedState("counter", "0")
    private val secondary = OwnedState("secondary", "10")
    private val route = OwnedState("route", "home")
    private var operationId by mutableStateOf("")
    private var operationKind by mutableStateOf("")
    fun operate(kind: String, id: String) {
        operationKind = kind
        when (kind) {
            "click" -> counter.write(id, (counter.read().toInt() + 1).toString())
            "multi" -> { counter.write(id, (counter.read().toInt() + 1).toString()); secondary.write(id, (secondary.read().toInt() + 5).toString()) }
            "navigate" -> route.write(id, if (route.read() == "home") "detail" else "home")
        }
        operationId = id
    }
    fun derivedRendered(id: String, value: Int) { android.util.Log.i("ReserveCompose", "derived:$id:$value") }
    @Composable fun Content() {
        val current = counter.read()
        val second = secondary.read()
        val screen = route.read()
        val id = operationId
        val kind = operationKind
        val derived = remember { derivedStateOf { counter.read().toInt() * 2 } }.value
        // long: coroutine绑定触发它的操作与状态快照；取消后不补发完成，旧任务不能冒充新操作的结果。
        LaunchedEffect(id) {
            if (id.isNotEmpty()) {
                val coroutineId = UUID.randomUUID().toString()
                counter.coroutineStarted(id, coroutineId, current)
                delay(80)
                counter.coroutineCompleted(id, coroutineId, current)
            }
        }
        Column {
            Text("RESERVE_COMPOSE_CAUSAL_V1")
            Text("COUNTER: $current SECONDARY: $second ROUTE: $screen")
            Text("OPERATION: $kind $id")
            Button(onClick = { operate("click", UUID.randomUUID().toString()) }) { Text("Increment owned state") }
            Button(onClick = { operate("multi", UUID.randomUUID().toString()) }) { Text("Update multi state") }
            Button(onClick = { operate("navigate", UUID.randomUUID().toString()) }) { Text("Navigate detail") }
        }
        SideEffect {
            if (id.isNotEmpty()) {
                counter.rendered(id, current)
                secondary.rendered(id, second)
                route.rendered(id, screen)
                derivedRendered(id, derived)
            }
        }
    }
}
