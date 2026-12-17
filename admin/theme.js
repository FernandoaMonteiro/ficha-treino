import { currentMode, onAppearanceChange } from '../js/appearance.js';
export { currentMode };
const root=document.documentElement;
export const paletteTokens={
  background:'bg',card:'card',accent:'accent',text:'text',muted:'muted',onAccent:'on-accent',outline:'outline',
};
let savedPalettes;

export function defaultPalette(mode) {
  const style=getComputedStyle(root);
  return Object.fromEntries(Object.entries(paletteTokens).map(([key,token])=>
    [key,style.getPropertyValue('--'+mode+'-'+token).trim()]));
}

function applyPalette(mode) {
  const palette=savedPalettes?.[mode+'_palette'];
  for(const [key,token] of Object.entries(paletteTokens)) {
    if(/^#[0-9a-f]{6}$/i.test(palette?.[key] || '')) root.style.setProperty('--'+token,palette[key]);
    else root.style.removeProperty('--'+token);
  }
}

export function applyBrandTheme(settings) {
  savedPalettes=settings;
  applyPalette(currentMode());
}
onAppearanceChange(applyPalette);
