# Evidencias de ciclo de pedidos

Revisión: `6c3636d343edec265e01ab3fe416c63a61caffe1`. Árbol Git: `1cb0626db31766ad61c9fbb878fa25a5c4d63033`.
Nivel: exhaustivo. Convex local aislado, Astro y Chromium. Datos sintéticos.
Segunda fase de exploración por el mismo agente, por prohibición de delegar.

Los PNG son capturas originales sin recortar ni reconstruir. Escritorio 1280 px;
móvil 390 × 844 px. Los nombres, correos y teléfonos pertenecen a datos de prueba.
Los logs conservan la salida real y solo normalizan rutas locales. No se incluyen
cookies, tokens, trazas de sesión ni archivos de entorno.

| Archivo | Qué permite comprobar |
| --- | --- |
| 01-nuevo.png | Nuevo pendiente, confirmación y sonido activado |
| 02-tracking-preparacion.png | Preparación visible al comprador |
| 03-reparto-sin-datos.png | Cola disponible sin datos del comprador |
| 04-reparto-aceptado.png | Datos del comprador solo tras aceptar y cobro a confirmar |
| 05-entregado-cobrado.png | Entrega terminal, etapas y pago actualizado |
| 06-desconexion.png | Aviso de desconexión |
| 07-historial-resumen.png | Detalle e importes diarios en escritorio |
| 08-transferencia-pendiente-movil.png | Servidor impide retirar sin confirmar transferencia |
| 09-cancelado-movil.png | Cancelación con motivo en tracking móvil |
| 10-resumen-movil.png | Ventas 200, cobrado 100, pendiente 100, completado 1 y cancelado 1 |

`servidor.log`: nueve escenarios, permisos, concurrencia, límites de fecha,
paginación, cobro y compatibilidad. `navegador.log`: cuatro escenarios reales,
incluida carrera simultánea contra Convex y lectura posterior de asignación.
Los controles estáticos y compilación constan en sus logs individuales.

El test de carrera exige `E2E_CONVEX_URL` local. La configuración adjunta usa un
servidor local ya iniciado y no inicia ni modifica despliegues. Para repetir,
preparar las funciones y autenticación en un deployment local aislado, iniciar
Astro contra ese deployment y ejecutar con la configuración adjunta.

El resumen requiere el backfill interno documentado en el código de la PR.
Los importes se agrupan por fecha de creación del pedido en Nicaragua y excluyen
pedidos cancelados; no representan movimientos de caja ni reembolsos.

La auditoría mantiene los mismos identificadores de avisos de la base; aumentan
las instancias repetidas de 93 a 100. No se repararon dependencias preexistentes
fuera del alcance.
