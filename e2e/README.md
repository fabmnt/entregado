# E2E aisladas

Ejecutar `pnpm install --frozen-lockfile`, `pnpm exec playwright install chromium`
y `pnpm e2e`. Requiere Docker Compose y puertos libres 33210 a 33214, 4327 y 4328.

El comando crea un backend Convex local exclusivo, despliega las funciones,
configura autenticación con secreto aleatorio y ejecuta Playwright. Al terminar,
incluso ante fallos, elimina el contenedor y su almacenamiento. No lee claves
cloud ni usa el deployment compartido. Rechaza checkouts con `.env.local` para
impedir que Astro/Convex carguen configuración compartida. Usa un checkout limpio,
no copies archivos de entorno desde otro worktree.

`pnpm exec playwright test` se rechaza salvo que el wrapper haya configurado el
entorno local. Los servidores de Playwright no se reutilizan para evitar probar
contra una instancia con otro backend. Las pruebas se ejecutan con un worker para
usar cuentas sintéticas invitadas distintas. La copia temporal de Convex envía los
enlaces de verificación a un buzón local de un solo uso. La prueba abre el enlace
y entra con la contraseña del propietario. No se usa un proveedor de correo real. No se suben trazas,
vídeos, cuerpos de peticiones o capturas que puedan contener sesiones.

La imagen oficial Convex se descarga de GHCR. Se fija por digest en `compose.yml`; actualizarlo junto al cliente Convex y comprobar CI. Esta instancia no sirve para
producción ni persiste datos. No ejecutar simultáneamente dos suites en la misma
máquina. El trap elimina únicamente el proyecto Docker creado por esta ejecución.
