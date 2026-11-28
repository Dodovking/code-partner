declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}
declare module '*?worker' {
  const W: { new (): Worker };
  export default W;
}
