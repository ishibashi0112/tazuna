' 税込みの計算
Public Module Calc
    Public Function Total(price As Integer, qty As Integer) As Integer
        If qty <= 0 Then
            Throw New ArgumentException("qty")
        End If
        Dim s As Integer = price * qty
        Return CInt(Math.Floor(s * 1.1))
    End Function

    Public Function Unused(x As Integer) As Integer
        Return x * 2
    End Function
End Module
