import gradient from 'gradient-string'
import { isBannerShown, markBannerShown } from './config.js'

// Frog art — each line kept at consistent raw width via padding
const FROG_LINES = [
  '        .---.     .---.     ',
  '      ( -o- )---( -o- )    ',
  '      ;-...-`   `-...-;    ',
  '     /                 \\   ',
  '    /                   \\  ',
  '   | /_               _\\ | ',
  "   \\`'.`'\"--.....--\"'`.'`/ ",
  "    \\  '.   `._.'   .'  /  ",
  " _.-''.  `-.___,.-`  .''-._",
  "`--._  `'-._____.-'`  _.--`",
  '     /                 \\   ',
  "    /.-'`\\   .'.   /`'-.\\  ",
  "   `      '.'   '.'        ",
]

// "rana" in Standard figlet font (4 lines)
// "CLI"  in Standard figlet font (5 lines) placed directly below
const RIGHT_LINES = [
  ' _ __ __ _ _ __   __ _  ',
  "| '__/ _` | '_ \\ / _` | ",
  '| | | (_| | | | | (_| | ',
  '|_|  \\__,_|_| |_|\\__,_| ',
  '                         ',
  '  ____ _     ___         ',
  ' / ___| |   |_ _|        ',
  '| |   | |    | |         ',
  '| |___| |___ | |         ',
  ' \\____|_____|___|        ',
]

// Start right block at this frog line index (vertically centred-ish)
const RIGHT_OFFSET = 2
const GAP = '  '

function localeUsesUtf8(locale: string): boolean {
  const normalized = locale.trim().toLowerCase()

  if (!normalized || normalized === 'c' || normalized === 'posix') {
    return false
  }

  return /(?:^|[._-])utf-?8(?:$|@)/.test(normalized) || normalized.endsWith('utf8')
}

function shouldUseGradientBanner(): boolean {
  const locale = process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG

  if (!locale) {
    return process.platform === 'win32'
  }

  return localeUsesUtf8(locale)
}

function buildBanner(): string {
  const lines: string[] = []
  const total = Math.max(FROG_LINES.length, RIGHT_OFFSET + RIGHT_LINES.length)

  for (let i = 0; i < total; i++) {
    const left  = FROG_LINES[i] ?? ' '.repeat(FROG_LINES[0].length)
    const ri    = i - RIGHT_OFFSET
    const right = ri >= 0 && ri < RIGHT_LINES.length ? RIGHT_LINES[ri] : ''
    lines.push(left + GAP + right)
  }

  return lines.join('\n')
}

const ranaGradient = gradient(['#CC785C', '#F5C07A', '#7EC8A4'])
const BANNER = buildBanner()

export function printBannerOnce(): void {
  if (isBannerShown()) return
  markBannerShown()

  console.log(shouldUseGradientBanner() ? ranaGradient.multiline(BANNER) : BANNER)
  console.log()
}
