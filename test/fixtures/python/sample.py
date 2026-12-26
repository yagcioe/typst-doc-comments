def area(r: float) -> float:
    r"""Area of a circle, `$ A = pi r^2 $`.

    ```typst_render
    $ A = integral_0^r 2 pi rho dif rho \
      = pi r^2 $
    ```
    """
    return 3.14159 * r * r


print(area(2.0))
