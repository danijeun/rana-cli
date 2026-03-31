declare module 'gradient-string' {
  type GradientFn = {
    (text: string): string
    multiline(text: string): string
  }
  function gradient(colors: string[]): GradientFn
  export = gradient
}
