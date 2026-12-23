/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#08131c',
        panel: '#101f2a',
        line: '#20323e',
        lime: '#a3e635',
        muted: '#91a2ae'
      },
      boxShadow: {
        glow: '0 14px 38px rgba(0, 0, 0, 0.24)'
      }
    }
  },
  plugins: []
};
