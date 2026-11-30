#!/usr/bin/env node
// Запуск CLI без сборки: tsx регистрирует загрузчик TypeScript.
import { register } from "tsx/esm/api";
register();
await import(new URL("../src/cli.ts", import.meta.url).href);
