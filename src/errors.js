// 定义统一业务错误类型和错误响应转换。
class AppError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.status = status
    this.details = details
  }
}

function toAppError(error) {
  if (error instanceof AppError) {
    return error
  }

  return new AppError(
    'INTERNAL_ERROR',
    error instanceof Error ? error.message : '服务内部错误',
    500,
  )
}

module.exports = {
  AppError,
  toAppError,
}
