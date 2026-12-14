# Cuentas y archivos

El registro público crea exclusivamente propietarios, nunca administradores. Está cerrado por defecto. Configura `BETA_ALLOWED_EMAILS` en el backend con correos exactos separados por comas, normalizados sin distinguir mayúsculas. Esta lista controla nuevas cuentas, no revoca cuentas existentes. Las invitaciones de repartidores las emite un gestor desde su negocio y no necesitan estar en esta lista.

## Configuración de correo

Configura `SITE_URL` con el origen exacto de la aplicación de negocios, `BETTER_AUTH_SECRET` con un secreto aleatorio y `AUTH_EMAIL_FROM` con un remitente autorizado de Resend. `RESEND_API_KEY` debe pertenecer a ese mismo servicio. Solo ese origen está autorizado, también en desarrollo. No pongas estas claves en variables públicas del frontend.

Los propietarios deben verificar su correo para iniciar sesión y para acceder con sesiones existentes. `/account-help` permite reenviar la verificación o solicitar recuperación. `/reset-password` consume el enlace de recuperación. Better Auth genera y valida los tokens, su vencimiento y su consumo único; el cambio de contraseña revoca las sesiones anteriores. Los repartidores conservan su acceso con credenciales creadas por su gestor y su estado activo sigue siendo obligatorio. No se envían enlaces de recuperación de propietario a repartidores.

Sin configuración de Resend el envío falla, sin registrar enlaces ni tokens. Better Auth puede responder al registro aunque falle su envío en segundo plano; configura el proveedor antes de abrir la beta y usa el reenvío para recuperar ese caso. Una respuesta genérica a recuperación no confirma que exista una cuenta.

## Aprovisionar un administrador

No existe un endpoint público de bootstrap ni una clave de bootstrap expuesta. Un operador con acceso al deployment debe invocar la función interna `auth:provisionAdmin` con el `authUserId` de una cuenta propietaria ya verificada. Obtén el identificador desde el panel privado de Convex, no de una petición del cliente. La función rechaza cuentas inexistentes, sin verificar y repartidores. Por ejemplo, desde el entorno autorizado del backend:

```sh
pnpm exec convex run auth:provisionAdmin '{"authUserId":"ID_DE_CUENTA_VERIFICADA"}'
```

Esta PR no ejecuta ese comando ni cambia variables o funciones del deployment compartido. Los administradores existentes conservan su rol, pero deben verificar su correo.

## Archivos

La action `files.upload` admite JPG, PNG y WebP hasta 2 MiB. Comprueba el tipo declarado y la firma del formato antes de almacenar, y registra el propietario autenticado. Las mutaciones de productos y negocios comprueban propiedad, metadatos y rol antes de vincular un archivo. No se aceptan identificadores de archivos ajenos, antiguos sin registro de propiedad o inexistentes. Los archivos existentes siguen visibles; para reemplazarlos hay que subir una imagen nueva. Las firmas identifican el formato, no sustituyen un decodificador completo ni un análisis antivirus.

Los repartidores no pueden subir, adjuntar ni borrar imágenes. El borrado público exige propiedad y conserva archivos todavía referenciados. La limpieza interna tras reemplazar o eliminar productos conserva referencias compartidas.

## Pruebas aisladas sin correo real

```sh
pnpm install --frozen-lockfile
pnpm --filter @entregado/backend test --reporter=verbose --disableConsoleIntercept
```

`convex-test` ejecuta las funciones y el componente Better Auth en memoria. Las cuentas y sesiones son sintéticas. El transporte de Resend se intercepta localmente con Vitest y captura los enlaces para verificar el flujo real de tokens sin enviar correo. No necesita deployment, credenciales reales ni acceso a datos compartidos. Estas pruebas no demuestran entrega del proveedor de correo.
