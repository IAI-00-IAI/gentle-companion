// Vite `?raw` imports (the help guide loads its per-language HTML as a string).
declare module '*?raw' {
  const content: string;
  export default content;
}
