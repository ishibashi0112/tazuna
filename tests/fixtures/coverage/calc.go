package calc

// Total は税込みの金額
func Total(price, qty int) int {
	if qty <= 0 {
		panic("qty")
	}
	s := price * qty
	return s * 110 / 100
}

func Unused(x int) int {
	return x * 2
}
