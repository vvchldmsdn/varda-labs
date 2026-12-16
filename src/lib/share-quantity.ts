// The four share columns use numeric(22,8). Prices and money have separate limits.
export const SHARE_SCALE = 8;
export const SHARE_INTEGER_DIGITS = 14;
export const SHARE_STEP = "0.00000001";
export const SHARE_QUANTITY = new RegExp('^\\d{1,' + SHARE_INTEGER_DIGITS + '}(?:\\.\\d{1,' + SHARE_SCALE + '})?$');
