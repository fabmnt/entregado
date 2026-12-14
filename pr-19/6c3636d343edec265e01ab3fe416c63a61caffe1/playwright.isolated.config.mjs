// Configuración ejecutada con rutas normalizadas para reproducir desde el repositorio.
import { defineConfig } from '@playwright/test'
export default defineConfig({
 testDir: './e2e/business',
 testMatch: ['lifecycle.spec.ts', 'rider.spec.ts', 'acceptance-race.spec.ts'],
 outputDir: './test-results',
 reporter: [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]],
 timeout: 120000, expect: { timeout: 20000 }, workers: 1,
 use: { baseURL: 'http://localhost:4323', browserName: 'chromium', screenshot: 'only-on-failure', trace: 'retain-on-failure' }
})
