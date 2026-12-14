# Ciclo de pedidos

Los pedidos nuevos conservan `pending`. El negocio confirma el pedido con
`preparing` y lo marca `ready`. Un retiro pasa de `ready` a `completed` por
acción del negocio. Un delivery pasa de `ready` a `accepted` cuando un repartidor
lo acepta, y solo ese repartidor puede completarlo. `accepted` significa en
camino, por compatibilidad con los pedidos existentes.

El negocio puede cancelar cualquier pedido abierto con un motivo de 1 a 500
caracteres. Los estados cerrados no admiten nuevas transiciones. Una cuenta
inactiva o un negocio suspendido no permiten operar como repartidor. Al
desactivar un repartidor, su pedido vuelve a `ready` sin datos de asignación.

Los pedidos disponibles para reparto no incluyen nombre, teléfono ni dirección
del comprador. El repartidor asignado obtiene esos datos después de aceptar.
El recibo público oculta el nombre y la dirección y conserva solo los últimos
cuatro dígitos del teléfono. Los administradores y el dueño del negocio conservan
el acceso necesario para gestionar sus pedidos.

Al confirmar una entrega o retiro en efectivo se registra el cobro en la misma
transacción. Una transferencia requiere que el negocio la marque pagada antes de
entregar. Los pedidos antiguos sin método de pago no se marcan pagados por
inferencia. Un negocio puede corregir el estado de pago de un pedido que no esté
cancelado. No se gestionan reembolsos.

## Resumen y compatibilidad

El historial y el resumen agrupan los pedidos por su fecha de creación en
Nicaragua, desde las 00:00 inclusive hasta las 00:00 del siguiente día exclusive.
Ventas incluye pedidos no cancelados; cobrado incluye los pagados; pendiente es
la diferencia. Los contadores muestran completados y cancelados. Esto describe
los pedidos del día elegido, no movimientos de caja según la fecha del cobro.

`@convex-dev/aggregate` mantiene las métricas dentro de la misma transacción de
cada cambio. Toda futura inserción debe llamar a `insertOrderMetrics`; las
actualizaciones deben usar `patchOrder`, ambas en `convex/orderMetrics.ts`.
La sincronización de creación es el único cambio en el cuerpo de `create`.

Después de desplegar, inicializar los pedidos anteriores con:

```sh
pnpm --filter @entregado/backend exec convex run orderMetrics:backfill '{"cursor":null}'
```

Esta operación interna procesa lotes, continúa con el scheduler y se puede
repetir sin duplicar valores. El resumen muestra un aviso de inicialización
pendiente hasta completar el proceso. No cambia estados ni importes originales.
En esta PR se ejecutó únicamente en un deployment local aislado.

## Actualización y pruebas

Ventas y reparto consultan cambios cada 5 segundos mientras la pestaña está
visible. El seguimiento del comprador consulta cada 12 segundos hasta un estado
terminal. Las pantallas avisan de desconexión y reintentan. El sonido se activa
mediante un botón y dura durante la visita actual; un pedido nuevo emite una
señal con Web Audio. Los formularios en edición no se reemplazan al actualizar.

Las pruebas de servidor usan `convex-test`, componentes reales en memoria e
identidades con sesiones Better Auth. Cubren permisos, aislamiento, carreras de
aceptación, cobro, compatibilidad y métricas. Las pruebas de navegador en
`e2e/business/lifecycle.spec.ts` cubren delivery, retiro, transferencia,
cancelación, desactivación, actualización automática y desconexión. Ejecútalas
contra un deployment y servidores locales aislados, no el deployment compartido.
