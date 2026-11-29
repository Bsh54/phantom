/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: ['./public/*.html', './public/*.js'],
  theme: {
    extend: {
      colors: {
        surface: '#0a151a',
        'surface-low': '#131d23',
        'surface-mid': '#172127',
        'surface-high': '#212b32',
        'surface-top': '#2c363d',
        'on-surface': '#d9e4ec',
        'on-surface-variant': '#bccac2',
        outline: '#86948d',
        'outline-dim': '#3d4a44',
        primary: '#59dcb5',
        'primary-dim': '#00a884',
        'on-primary': '#00382a',
        secondary: '#6cd9bc',
        tertiary: '#70d2ff',
        'bubble-me': '#004d41',
        'bubble-them': '#212b32',
        danger: '#ffb4ab',
        star: '#f2c948',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
