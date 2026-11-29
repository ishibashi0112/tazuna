# 税込みの計算
def total(price, qty):
    if qty <= 0:
        raise ValueError("qty")
    s = price * qty
    return int(s * 1.1)


def unused(x):
    return x * 2
