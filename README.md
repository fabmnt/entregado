# Entregado

Pedidos, inventario y entrega para negocios en Nicaragua. Cada negocio tiene su
propia tienda y panel dentro de una aplicación compartida. Todos los negocios
usan una misma base de datos y despliegue, con sus operaciones aisladas. Esta
web general lista los negocios y es donde se registran.

## Apps y paquetes

- `apps/web` — web general (directorio y registro), puerto 4321
- `apps/business` — una sola aplicación para todos los negocios (tienda y
  admin), puerto 4322. El aislamiento es por negocio (slug o subdominio), no
  por deploy
- `packages/backend` — Convex compartido: un deployment, muchos negocios
- `packages/ui` — componentes shadcn (Base UI)
- `packages/types` — tipos y constantes del dominio
- `packages/utils` — helpers compartidos (teléfono +505, C$)
- App móvil: más adelante, en este mismo monorepo

## Comandos

```bash
pnpm install
pnpm dev:backend
pnpm dev:web
pnpm dev:business
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Componentes UI

Desde la raíz:

```bash
pnpm dlx shadcn@latest add button -c apps/web
```

## Preparación operativa

Consulta [operaciones](docs/operaciones.md) para dominios, contenido legal,
monitoreo, respaldo, restauración y rollback. `pnpm ops:check` valida la
configuración de publicación y `pnpm e2e` usa exclusivamente Convex desechable.
No ejecutes pruebas contra el deployment compartido.

### Operación y pedidos

Cada negocio configura horarios de Nicaragua (UTC-6), cierre temporal,
modalidades de entrega, tarifa fija, preparación y métodos de pago en
`/admin/<slug>/operations`. Sin configuración previa se conservan retiro,
delivery sin tarifa y ambos métodos de pago. Los horarios tienen un intervalo
por día y terminan el mismo día; sin días seleccionados no restringen el horario.

Los productos pueden tener existencias opcionales. Vacío desactiva el control;
cero muestra agotado. Crear el pedido reserva las unidades en la misma
transacción y cancelar las restituye una sola vez. La tarifa queda guardada
junto al total del pedido, aunque cambie después la configuración del negocio.

El servidor de la tienda y el deployment Convex deben configurar el mismo
`ORDER_SERVER_SECRET`, generado de forma aleatoria y sin prefijo `PUBLIC_`.
Sin esta variable, crear pedidos falla de forma cerrada. El servidor obtiene el
origen de `Astro.clientAddress`, suministrado por el adaptador de confianza,
y lo transforma con HMAC antes de enviarlo a Convex. No se acepta un origen
proporcionado por el formulario ni se leen cabeceras de IP manualmente.
Los límites son cinco pedidos por teléfono y negocio, y veinte por origen,
en ventanas de diez minutos. Un reintento idéntico devuelve el pedido existente.
Al cambiar cantidades, quitar productos o vaciar el carrito se renueva la clave
de envío. Los pedidos recientes se guardan en una cookie local por negocio,
limitada a cinco referencias y treinta días.
