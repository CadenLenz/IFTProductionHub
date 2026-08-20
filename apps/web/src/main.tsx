import React from "react";
import ReactDOM from "react-dom/client";
import "./load/browserLifecycleProbe";
import { CssBaseline, ThemeProvider, createTheme } from "@mui/material";
import { Theme as AstryxTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import App from "./App";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "./styles.css";
import { brandTokens } from "./design/tokens";

const theme = createTheme({
  palette: {
    mode: "light",
    primary: { main: brandTokens.primary, dark: brandTokens.primaryHover, contrastText: "#FFFFFF" },
    secondary: { main: brandTokens.info },
    background: { default: brandTokens.background, paper: brandTokens.surface },
    text: { primary: brandTokens.textPrimary, secondary: brandTokens.textSecondary },
    divider: brandTokens.border,
    success: { main: brandTokens.success },
    warning: { main: brandTokens.warning },
    error: { main: brandTokens.error },
    info: { main: brandTokens.info }
  },
  shape: { borderRadius: brandTokens.radius },
  spacing: brandTokens.spacingUnit,
  typography: {
    fontFamily: brandTokens.fontFamily,
    h1: { fontSize: "clamp(1.75rem, 2.2vw, 2.6rem)", fontWeight: 700, lineHeight: 1.1 },
    h2: { fontSize: "clamp(1.25rem, 1.6vw, 1.75rem)", fontWeight: 700, lineHeight: 1.18 },
    h3: { fontSize: "clamp(1.12rem, 1.2vw, 1.38rem)", fontWeight: 650, lineHeight: 1.22 },
    body1: { fontSize: "1rem", lineHeight: 1.5 },
    body2: { fontSize: "0.9rem", lineHeight: 1.45 },
    button: { textTransform: "none", fontWeight: 700 }
  },
  components: {
    MuiCard: { styleOverrides: { root: { borderRadius: brandTokens.radiusMedium, boxShadow: brandTokens.shadowLow, border: `1px solid ${brandTokens.border}` } } },
    MuiButton: {
      defaultProps: { variant: "contained" },
      styleOverrides: {
        root: {
          minHeight: brandTokens.controlHeight,
          borderRadius: brandTokens.radiusSmall,
          boxShadow: "none",
          "&:focus-visible": {
            outline: `3px solid ${brandTokens.focusRing}`,
            outlineOffset: 2
          }
        }
      }
    },
    MuiTab: {
      styleOverrides: {
        root: {
          minHeight: 44,
          textTransform: "none",
          fontWeight: 700,
          "&.Mui-focusVisible": {
            outline: `3px solid ${brandTokens.focusRing}`,
            outlineOffset: -3
          }
        }
      }
    },
    MuiTextField: {
      defaultProps: { variant: "outlined" }
    }
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AstryxTheme theme={neutralTheme} mode="light">
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <App />
      </ThemeProvider>
    </AstryxTheme>
  </React.StrictMode>
);
