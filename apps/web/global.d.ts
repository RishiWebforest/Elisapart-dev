// The German locale file is the shape of every text key: a key a page uses but de.json lacks fails
// the typecheck instead of showing the raw key on screen.
import type de from './messages/de.json';

declare module 'next-intl' {
  interface AppConfig {
    Messages: typeof de;
  }
}
