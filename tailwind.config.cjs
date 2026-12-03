const { nextui } = require('@nextui-org/react');
const plugin = require('tailwindcss/plugin');

const blue = {
    50: '#f3f7ff', 100: '#e5efff', 200: '#c7dcff', 300: '#a6c8ff', 400: '#7aa8ff',
    500: '#4b8bf5', 600: '#1763d7', 700: '#1258c0', 800: '#1e3c69', 900: '#172b4b',
};
const gray = {
    50: '#f9fafe', 100: '#f1f3f9', 200: '#e6e9f1', 300: '#c8cdd9', 400: '#7d8697',
    500: '#60697a', 600: '#4e5768', 700: '#353f51', 800: '#282d3b', 900: '#1c1f2a',
};

// Both the window CSS and the component library use the same surface and action colors.
const light = {
    paper: '#f1f3f9', sidebar: '#eeeff8', panel: '#ffffff', well: '#f5f6fb', hover: '#e6e9f2',
    text: '#1c2230', secondary: '#475267', muted: '#5e687a', faint: '#a1aabc',
    line: '#e3e6ef', 'line-strong': '#c9cfdd', accent: '#1763d7', link: '#1258c0',
    'on-accent': '#ffffff', 'accent-hover': '#1258c0', 'accent-soft': '#e5efff', focus: '#1763d7',
};
const dark = {
    paper: '#12141a', sidebar: '#181a22', panel: '#1c1f2a', well: '#232632', hover: '#2c303f',
    text: '#eef0f8', secondary: '#c3cad9', muted: '#a3adc0', faint: '#737e92',
    line: '#303543', 'line-strong': '#444c60', accent: '#4b8bf5', link: '#92b8ff',
    'on-accent': '#0e192c', 'accent-hover': '#6ba0f8', 'accent-soft': '#273b5e', focus: '#8ab2ff',
};

function semanticTheme(tokens, isDark) {
    const shades = (palette) => isDark
        ? Object.fromEntries(Object.keys(palette).map((key, i) => [key, Object.values(palette).reverse()[i]]))
        : palette;
    return {
        colors: {
            background: tokens.paper, foreground: tokens.text, content1: tokens.panel, content2: tokens.well,
            content3: tokens.hover, content4: tokens['line-strong'], divider: tokens.line, focus: tokens.focus,
            default: { ...shades(gray), DEFAULT: tokens.hover, foreground: tokens.text },
            primary: { ...shades(blue), DEFAULT: tokens.accent, foreground: tokens['on-accent'] },
            secondary: { DEFAULT: isDark ? '#c3b8ff' : '#6453ab', foreground: isDark ? '#231947' : '#fff' },
            success: { DEFAULT: isDark ? '#76d69c' : '#237c49', foreground: isDark ? '#103520' : '#fff' },
            warning: { DEFAULT: isDark ? '#ffcb77' : '#92600c', foreground: isDark ? '#372500' : '#fff' },
            danger: { DEFAULT: isDark ? '#ff9096' : '#b8293d', foreground: isDark ? '#410c12' : '#fff' },
        },
    };
}

const variables = (tokens) => Object.fromEntries(Object.entries(tokens).map(([key, value]) => [`--snap-${key}`, value]));

module.exports = {
    content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}', './node_modules/@nextui-org/theme/dist/**/*.{js,ts,jsx,tsx}'],
    theme: { extend: { colors: { snap: blue, ink: gray } } },
    darkMode: 'class',
    plugins: [
        nextui({
            layout: { radius: { small: '10px', medium: '12px', large: '16px' } },
            themes: { light: semanticTheme(light, false), dark: semanticTheme(dark, true) },
        }),
        plugin(({ addBase }) => addBase({
            ':root': variables(light),
            '.dark': variables(dark),
        })),
    ],
};
