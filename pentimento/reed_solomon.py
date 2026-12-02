"""Small systematic RS(255, 207) codec over GF(256).

Primitive polynomial 0x11d, generator alpha=2, consecutive roots alpha^0..47.
The decoder uses Berlekamp-Massey, Chien search and a GF Vandermonde solve.
This is research/prototype code, not a cryptographic authenticity mechanism.
"""

EXP = [0] * 512
LOG = [0] * 256
x = 1
for i in range(255):
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if x & 256:
        x ^= 0x11D
for i in range(255, 512):
    EXP[i] = EXP[i - 255]


def mul(a, b):
    return EXP[LOG[a] + LOG[b]] if a and b else 0


def div(a, b):
    if not b:
        raise ZeroDivisionError("GF division by zero")
    return EXP[(LOG[a] - LOG[b]) % 255] if a else 0


def poly_eval(poly, a):
    value = 0
    for c in poly:
        value = mul(value, a) ^ c
    return value


def poly_mul(a, b):
    out = [0] * (len(a) + len(b) - 1)
    for i, aa in enumerate(a):
        for j, bb in enumerate(b):
            out[i + j] ^= mul(aa, bb)
    return out


def encode(data, nsym=48):
    if not data or len(data) + nsym > 255:
        raise ValueError("Invalid RS block length")
    generator = [1]
    for i in range(nsym):
        generator = poly_mul(generator, [1, EXP[i]])
    work = list(data) + [0] * nsym
    for i in range(len(data)):
        coefficient = work[i]
        if coefficient:
            for j in range(1, len(generator)):
                work[i + j] ^= mul(generator[j], coefficient)
    return bytes(data) + bytes(work[-nsym:])


def syndromes(codeword, nsym):
    return [poly_eval(codeword, EXP[i]) for i in range(nsym)]


def solve(matrix, values):
    n = len(values)
    augmented = [list(row) + [v] for row, v in zip(matrix, values)]
    for col in range(n):
        pivot = next((r for r in range(col, n) if augmented[r][col]), None)
        if pivot is None:
            raise ValueError("Singular error system")
        augmented[col], augmented[pivot] = augmented[pivot], augmented[col]
        scale = augmented[col][col]
        augmented[col] = [div(v, scale) for v in augmented[col]]
        for row in range(n):
            if row == col:
                continue
            factor = augmented[row][col]
            if factor:
                augmented[row] = [a ^ mul(factor, b)
                                  for a, b in zip(augmented[row], augmented[col])]
    return [augmented[i][-1] for i in range(n)]


def decode(codeword, nsym=48):
    if len(codeword) > 255 or len(codeword) <= nsym:
        raise ValueError("Invalid RS block length")
    syn = syndromes(codeword, nsym)
    if not any(syn):
        return bytes(codeword[:-nsym]), 0
    # Ascending coefficients for the error-locator polynomial.
    locator, previous = [1] + [0] * nsym, [1] + [0] * nsym
    degree, shift, old_discrepancy = 0, 1, 1
    for n in range(nsym):
        discrepancy = syn[n]
        for i in range(1, degree + 1):
            discrepancy ^= mul(locator[i], syn[n - i])
        if discrepancy == 0:
            shift += 1
            continue
        saved = locator.copy()
        factor = div(discrepancy, old_discrepancy)
        for j in range(nsym + 1 - shift):
            locator[j + shift] ^= mul(factor, previous[j])
        if 2 * degree <= n:
            degree = n + 1 - degree
            previous, old_discrepancy, shift = saved, discrepancy, 1
        else:
            shift += 1
    if degree == 0 or 2 * degree > nsym:
        raise ValueError("RS correction capacity exceeded")
    locations, xs = [], []
    for pos in range(len(codeword)):
        exponent = len(codeword) - 1 - pos
        inverse = EXP[(-exponent) % 255]
        if poly_eval(list(reversed(locator[:degree + 1])), inverse) == 0:
            locations.append(pos)
            xs.append(EXP[exponent % 255])
    if len(locations) != degree:
        raise ValueError("Cannot locate all RS errors")
    matrix = [[1 if row == 0 else EXP[(LOG[a] * row) % 255] for a in xs]
              for row in range(degree)]
    magnitudes = solve(matrix, syn[:degree])
    corrected = list(codeword)
    for pos, magnitude in zip(locations, magnitudes):
        corrected[pos] ^= magnitude
    if any(syndromes(corrected, nsym)):
        raise ValueError("RS syndrome check failed")
    return bytes(corrected[:-nsym]), len(locations)
