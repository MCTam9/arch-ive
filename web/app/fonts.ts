// Font loading for the OFL families, kept apart from tokens.css so the token
// file stays pure CSS. The display face is Argent Pixel CF, which is a
// commercial licence and so is self-hosted via @font-face in tokens.css from
// files that are never committed -- Jacquard 12 below is what a clone without
// them falls back to, not decoration.
//
// Two typefaces, by decision (2026-12-01): Argent Pixel for chrome, IBM Plex
// Sans for everything a reader reads -- UI, prose and data. JetBrains Mono
// carried data, UI and prose before that; three faces was one too many for a
// professional reference tool, and a monospace made long guidance slow going.
// Numbers keep their own treatment through Plex's tabular figures and weight
// (globals.css .font-mono), not through a second text face.
import { IBM_Plex_Sans, Jacquard_12, Pixelify_Sans } from "next/font/google";

export const plexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  // 400 text, 500 data values and links, 600 card and record titles.
  weight: ["400", "500", "600"],
  variable: "--font-plex-sans",
  display: "swap",
});

export const jacquard12 = Jacquard_12({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-jacquard-12",
  display: "swap",
});

export const pixelifySans = Pixelify_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-pixelify-sans",
  display: "swap",
});

export const fontVariables = [plexSans.variable, jacquard12.variable, pixelifySans.variable].join(" ");
