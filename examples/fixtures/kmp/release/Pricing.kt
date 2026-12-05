package owned.kmp

data class OrderInput(val sku: String, val quantity: Int)
interface PriceGateway {
    suspend fun unitPrice(sku: String): Int
    suspend fun discount(sku: String): Int
}

private fun checkedGross(quantity: Int, unitPrice: Int): Int {
    // long: 最小货币单位用Long检查溢出，非法订单不能经优化后变成正常金额。
    require(quantity in 1..100 && unitPrice >= 0)
    val gross = quantity.toLong() * unitPrice
    require(gross <= Int.MAX_VALUE)
    return gross.toInt()
}

private inline fun applyDiscount(gross: Int, discount: Int): Int {
    require(discount in 0..gross)
    return gross - discount
}

suspend fun quote(input: OrderInput, gateway: PriceGateway): Int {
    require(input.sku.isNotBlank())
    // long: 两个挂起点分别等待报价和折扣，Release必须保留实际状态机才能回查恢复位置。
    val unitPrice = gateway.unitPrice(input.sku)
    val discount = gateway.discount(input.sku)
    return applyDiscount(checkedGross(input.quantity, unitPrice), discount)
}
