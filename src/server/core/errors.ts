export type ErrorCode =
  | 'UNAUTHORIZED' | 'NOT_FOUND' | 'VALIDATION_ERROR' | 'CITY_NOT_SERVED' | 'OUT_OF_DELIVERY_AREA'
  | 'RESTAURANT_CLOSED' | 'ALLERGEN_CONFLICT' | 'DIET_CONFLICT' | 'CART_EMPTY' | 'CART_RESTAURANT_MISMATCH'
  | 'QUANTITY_LIMIT' | 'BUDGET_EXCEEDED' | 'RECONFIRMATION_REQUIRED' | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_USED' | 'CONFIRMATION_CART_CHANGED' | 'ORDER_NOT_CANCELLABLE'
  | 'EMAIL_TAKEN' | 'INVALID_CREDENTIALS' | 'RATE_LIMITED';

export class TwiggyError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public hint?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
  toJSON() {
    return { code: this.code, message: this.message, hint: this.hint, details: this.details };
  }
}

export const httpStatus: Partial<Record<ErrorCode, number>> = {
  UNAUTHORIZED: 401, INVALID_CREDENTIALS: 401, NOT_FOUND: 404, VALIDATION_ERROR: 400, CITY_NOT_SERVED: 400,
  EMAIL_TAKEN: 409, RATE_LIMITED: 429,
};
