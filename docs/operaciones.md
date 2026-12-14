# Preparación operativa

## Publicación y dominios

Hay dos proyectos Vercel desde el mismo repositorio, con raíz `apps/web` y
`apps/business`. Instalar desde el workspace con pnpm y construir la aplicación
correspondiente. Usan el mismo deployment Convex. No ejecutar `convex deploy`
desde cada build de frontend: publicar backend una sola vez y coordinar versiones.

Antes de promover, ejecutar `pnpm ops:check` con el conjunto completo de variables
aprobadas. Valida orígenes HTTPS, dominios distintos, pareja Convex cloud/site,
`SITE_URL` igual al dominio business y contenido legal y soporte configurados.
El comando no carga `.env` ni imprime valores. Configurar las variables públicas
en ambos proyectos y `SITE_URL` en ambos builds y en Convex. Configurar
`ORDER_SERVER_SECRET` con al menos 32 caracteres aleatorios solo en la aplicación
de negocios y Convex, con el mismo valor en ambos. Configurar `BETTER_AUTH_SECRET`,
`BETA_ALLOWED_EMAILS`, `RESEND_API_KEY` y `AUTH_EMAIL_FROM` solo en Convex.
Seguir [la guía de cuentas](../packages/backend/ACCOUNT_SECURITY.md) para verificar
el remitente, invitar a propietarios y aprovisionar el administrador. Añadir DNS
y certificados en Vercel, comprobar ambos dominios y cookies de sesión en staging.
Las variables públicas se incorporan al build: un cambio requiere reconstruir.

Publicar texto legal revisado por el responsable en `PUBLIC_PRIVACY_TEXT` y
`PUBLIC_TERMS_TEXT`; se muestra como texto escapado, sin HTML. Configurar
`PUBLIC_SUPPORT_URL` con una página HTTPS propia. Sin ellos las páginas muestran
que están pendientes, nunca una identidad, jurisdicción o contacto inventado.
No publicar hasta aprobar contenido, responsable, tratamiento de datos,
conservación, derechos y condiciones aplicables al negocio y país reales.

## CI y controles externos

CI ejecuta formato, lint, tipos, pruebas, build y e2e contra Convex desechable.
No contiene secretos cloud ni puede desplegar producción. Configurar protección
de main para exigir los jobs `quality` y `e2e`, revisión y prohibición de bypass.
Revisar acciones y fijar SHAs y digest de Convex según política del equipo.
No tratar tests unitarios vacíos como cobertura de negocio. Los e2e existentes
siguen siendo el recorrido integrado y no alteran implementación de pedidos/auth.

## Fallos y alertas

`/api/health` en ambas apps es liveness, no garantiza que Convex funcione.
Configurar un monitor externo para esas dos URLs y una lectura pública del
catálogo con datos sintéticos. Alertar tras tres fallos consecutivos, cada minuto,
y recuperar tras dos éxitos. Elegir responsable, canal y horario externamente.
No se envían alertas ni se conectan servicios desde el repositorio.

El middleware web emite solo `event`, `app`, `status` en fallos 5xx. No registra
URL, query, error original, usuario, teléfono, email, cookies ni cuerpos.
Configurar en Vercel alertas por tasa 5xx y en Convex por errores de funciones,
latencia y uso. Filtrar campos antes de exportar logs: el middleware no controla
logs internos de proveedores ni los del backend existente. Desactivar captura de
cuerpos, IP, sesiones y breadcrumbs en cualquier integración; usar datos sintéticos
para provocar un fallo en staging, comprobar recepción y recuperación y registrar
fecha y responsable. Esto queda pendiente de configuración externa.

## Respaldo y restauración

Operación manual autorizada por el responsable, nunca desde CI o e2e. Guardar
respaldo cifrado fuera del repositorio, acceso restringido, retención y caducidad
acordadas. Los respaldos contienen datos personales y material de autenticación.
No adjuntarlos a PRs ni logs. Registrar deployment, SHA, fecha, tamaño y checksum,
sin claves. El export no sustituye copia de variables, configuración ni código.

1. En un checkout con la versión aprobada, verificar `convex export --help` y
   `convex import --help` del CLI fijado en lockfile. Seleccionar explícitamente
   deployment con un archivo de entorno privado, nunca confiar en el predeterminado.
2. Ejecutar `pnpm --filter @entregado/backend exec convex export --env-file
/ruta/privada/source.env --path /ruta/privada/snapshot.zip --include-file-storage`.
   Confirmar checksum (`sha256sum`), tamaño no cero y estructura ZIP (`unzip -l`)
   sin imprimir contenido. Verificar que incluye tablas de componentes y archivos.
3. Preparar deployment de recuperación vacío y aislado, desplegar el mismo SHA y
   componentes, cargar sus variables por canal privado. Nunca restaurar sobre el
   deployment compartido o producción sin autorización específica.
4. Ejecutar `pnpm --filter @entregado/backend exec convex import --env-file
/ruta/privada/recovery.env /ruta/privada/snapshot.zip`. No usar `--replace` ni
   `--replace-all` automáticamente. Ante incompatibilidad detenerse y conservar
   origen y copia. La restauración de componentes debe comprobarse con la versión
   concreta del CLI; no dar por recuperadas sesiones o relaciones solo por importar.
5. Comparar recuentos de cada tabla/componente, referencias y descarga/checksum de
   archivos; probar login sintético, catálogo y lectura de un pedido sintético.
   Registrar tiempos de export/import y diferencias antes de declarar recuperado.
   Destruir solo el entorno de recuperación creado para el ensayo autorizado.

Objetivos RPO/RTO, periodicidad y responsable requieren decisión externa. Ensayar
con datos sintéticos primero. Sin ensayo de componentes y archivos, recuperación
es parcial. La PR no realiza una copia del entorno compartido.

## Rollback

Conservar SHA y deployment Vercel anterior de ambas apps, versión backend,
variables y respaldo antes de publicar. En staging desplegar versión nueva,
comprobar salud y navegación; volver a la versión anterior de ambas apps y repetir
salud, catálogo y login sintéticos. Registrar URLs, SHA y resultados sin tokens.
En una incidencia, pausar promoción y promover los deployments Vercel anteriores.
Revertir código backend solo si el esquema y los datos siguen siendo compatibles;
no confundir rollback de código con deshacer escrituras. Si hay incompatibilidad,
aplicar corrección hacia adelante o restaurar a otro deployment validado y acordar
el cambio de tráfico. Nunca importar una copia sobre producción para hacer rollback.

## Ensayo local automatizado

`pnpm e2e` importa un negocio sintético explícito, exporta un ZIP, prepara un
segundo backend vacío, despliega el mismo código, importa la copia y vuelve a
exportar. Compara documentos completos ordenados y archivos sin imprimir su
contenido. Los ZIP viven en `/tmp` con directorio privado y se borran al terminar.
El ensayo actual cubre documentos del catálogo y estructura y tablas generadas de componentes;
no acredita recuperación de cuentas, sesiones ni archivos no vacíos. Esas pruebas
con datos sintéticos deben completarse antes de operar con datos reales.

Los builds con `VERCEL_ENV=production` rechazan configuración operativa incompleta.
Para ese control, `SITE_URL` también debe estar disponible durante el build de
ambas apps (es un origen público, nunca el secreto de autenticación). En otros
entornos la validación se ejecuta explícitamente con `pnpm ops:check`.
