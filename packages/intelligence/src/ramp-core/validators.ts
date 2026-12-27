export type EcuadorDocumentKind = 'cedula' | 'ruc_natural' | 'ruc_public' | 'ruc_private';

export type EcuadorDocumentValidationResult =
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly kind: EcuadorDocumentKind;
      readonly provinceCode: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export type MexicanClabeValidationResult =
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly bankCode: string;
      readonly branchCode: string;
      readonly accountNumber: string;
      readonly checkDigit: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

const ECUADOR_MOD10_COEFFS = [2, 1, 2, 1, 2, 1, 2, 1, 2] as const;
const ECUADOR_PUBLIC_MOD11_COEFFS = [3, 2, 7, 6, 5, 4, 3, 2] as const;
const ECUADOR_PRIVATE_MOD11_COEFFS = [4, 3, 2, 7, 6, 5, 4, 3, 2] as const;
const CLABE_WEIGHTS = [3, 7, 1] as const;

function toDigits(value: string): readonly number[] {
  return Array.from(value, (char) => char.charCodeAt(0) - 48);
}

function isValidEcuadorProvince(provinceCode: string): boolean {
  const code = Number.parseInt(provinceCode, 10);
  // SRI assigns provinces 01-24 plus 30 for citizens registered abroad.
  return (code >= 1 && code <= 24) || code === 30;
}

function passesEcuadorMod10(digits: readonly number[]): boolean {
  let sum = 0;
  for (let i = 0; i < ECUADOR_MOD10_COEFFS.length; i += 1) {
    const product = (digits[i] ?? 0) * (ECUADOR_MOD10_COEFFS[i] ?? 0);
    sum += product >= 10 ? product - 9 : product;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === digits[9];
}

function passesEcuadorMod11(
  digits: readonly number[],
  coeffs: readonly number[],
  checkIndex: number
): boolean {
  let sum = 0;
  for (let i = 0; i < coeffs.length; i += 1) {
    sum += (digits[i] ?? 0) * (coeffs[i] ?? 0);
  }
  const remainder = sum % 11;
  const expected = remainder === 0 ? 0 : 11 - remainder;
  if (expected === 10) {
    return false;
  }
  return expected === digits[checkIndex];
}

export function validateEcuadorCedulaOrRuc(value: string): EcuadorDocumentValidationResult {
  const normalized = value.trim();
  if (!/^\d{10}$/.test(normalized) && !/^\d{13}$/.test(normalized)) {
    return {
      ok: false,
      reason: 'Ecuadorian cédula must be 10 digits or RUC must be 13 digits.',
    };
  }

  const provinceCode = normalized.slice(0, 2);
  if (!isValidEcuadorProvince(provinceCode)) {
    return {
      ok: false,
      reason: `Invalid Ecuadorian province code "${provinceCode}".`,
    };
  }

  const digits = toDigits(normalized);
  const thirdDigit = digits[2] ?? -1;

  if (normalized.length === 10) {
    if (thirdDigit < 0 || thirdDigit > 5) {
      return {
        ok: false,
        reason: `Invalid third digit "${thirdDigit}" for Ecuadorian cédula.`,
      };
    }
    if (!passesEcuadorMod10(digits)) {
      return {
        ok: false,
        reason: 'Invalid Ecuadorian cédula Modulo-10 check digit.',
      };
    }
    return {
      ok: true,
      normalized,
      kind: 'cedula',
      provinceCode,
    };
  }

  if (thirdDigit >= 0 && thirdDigit <= 5) {
    if (normalized.slice(10, 13) === '000') {
      return {
        ok: false,
        reason: 'Ecuadorian natural-person RUC establishment code cannot be "000".',
      };
    }
    if (!passesEcuadorMod10(digits)) {
      return {
        ok: false,
        reason: 'Invalid Ecuadorian natural-person RUC Modulo-10 check digit.',
      };
    }
    return {
      ok: true,
      normalized,
      kind: 'ruc_natural',
      provinceCode,
    };
  }

  if (thirdDigit === 6) {
    if (normalized.slice(9, 13) === '0000') {
      return {
        ok: false,
        reason: 'Ecuadorian public-entity RUC establishment code cannot be "0000".',
      };
    }
    if (!passesEcuadorMod11(digits, ECUADOR_PUBLIC_MOD11_COEFFS, 8)) {
      return {
        ok: false,
        reason: 'Invalid Ecuadorian public-entity RUC Modulo-11 check digit.',
      };
    }
    return {
      ok: true,
      normalized,
      kind: 'ruc_public',
      provinceCode,
    };
  }

  if (thirdDigit === 9) {
    if (normalized.slice(10, 13) === '000') {
      return {
        ok: false,
        reason: 'Ecuadorian private-entity RUC establishment code cannot be "000".',
      };
    }
    if (!passesEcuadorMod11(digits, ECUADOR_PRIVATE_MOD11_COEFFS, 9)) {
      return {
        ok: false,
        reason: 'Invalid Ecuadorian private-entity RUC Modulo-11 check digit.',
      };
    }
    return {
      ok: true,
      normalized,
      kind: 'ruc_private',
      provinceCode,
    };
  }

  return {
    ok: false,
    reason: `Invalid third digit "${thirdDigit}" for Ecuadorian RUC.`,
  };
}

export function isValidEcuadorCedulaOrRuc(value: string): boolean {
  return validateEcuadorCedulaOrRuc(value).ok;
}

export function validateMexicanClabe(value: string): MexicanClabeValidationResult {
  const normalized = value.trim();
  if (!/^\d{18}$/.test(normalized)) {
    return {
      ok: false,
      reason: 'Mexican CLABE must be exactly 18 digits.',
    };
  }

  const bankCode = normalized.slice(0, 3);
  if (bankCode === '000') {
    return {
      ok: false,
      reason: 'Mexican CLABE bank code cannot be "000".',
    };
  }

  const digits = toDigits(normalized);
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const weight = CLABE_WEIGHTS[i % CLABE_WEIGHTS.length] ?? 1;
    sum += ((digits[i] ?? 0) * weight) % 10;
  }
  const expected = (10 - (sum % 10)) % 10;
  if (expected !== digits[17]) {
    return {
      ok: false,
      reason: 'Invalid Mexican CLABE check digit.',
    };
  }

  return {
    ok: true,
    normalized,
    bankCode,
    branchCode: normalized.slice(3, 6),
    accountNumber: normalized.slice(6, 17),
    checkDigit: normalized.slice(17, 18),
  };
}

export function isValidMexicanClabe(value: string): boolean {
  return validateMexicanClabe(value).ok;
}
