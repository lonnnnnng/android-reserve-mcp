package owned.kmp

// long: 金额以最小货币单位计算，拒绝负数与溢出；同一请求对象贯穿共享业务和Android回执。
data class OrderInput(val sku: String, val quantity: Int, val unitPrice: Int, val discount: Int)
fun calculateTotal(input: OrderInput): Int {
    require(input.sku.isNotBlank() && input.quantity in 1..100 && input.unitPrice >= 0 && input.discount >= 0)
    val gross = input.quantity.toLong() * input.unitPrice
    require(gross <= Int.MAX_VALUE && input.discount <= gross)
    return (gross - input.discount).toInt()
}
