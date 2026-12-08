export class BridgeError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function publicError(error) {
  if (error instanceof BridgeError) {
    return { code: error.code, message: error.message, ...error.details };
  }
  return { code: 'INTERNAL', message: 'AI 브리지 작업에 실패했습니다.' };
}
