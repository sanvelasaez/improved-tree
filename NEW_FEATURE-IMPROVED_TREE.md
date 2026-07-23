# Propuesta de desarrollo a implementar

La solucion correcta es crear un modulo nuevo en modules_v4/, no tocar el core. El modulo debe implementar:

ModuleCustomInterface
ModuleTabInterface
ModuleChartInterface
ModuleConfigInterface

Asi puede aparecer como:

- Nueva pestana en la pagina de cada individuo.
- Nuevo grafico/arbol accesible desde el menu de graficos.
- Modulo configurable desde administracion.
- Pestana favorita por orden de tabs, sin hackear webtrees.

No conviene extender directamente el arbol interactivo actual, porque su clase interna tiene dependencias y rutas hardcodeadas al modulo core tree.

Hallazgos Clave

- webtrees detecta modulos custom con modules_v4/*/module.php. Ver app/Services/ModuleService.php:682.
- El modulo nativo del arbol interactivo esta en app/Module/InteractiveTreeModule.php:36.
- La vista de tabs activa la primera pestana disponible si no hay hash en la URL. Ver resources/views/individual-page-tabs.phtml:56.
- Las acciones de modulo usan el patron getXAction() / postXAction(). Ver app/Http/RequestHandlers/ModuleAction.php:70.
- ModuleTabTrait ya resuelve con seguridad el endpoint AJAX de tabs. Ver app/Module/ModuleTabTrait.php:126.
- assetUrl() sirve assets del modulo con cache hash y proteccion basica contra traversal. Ver app/Module/ModuleCustomTrait.php:150.
- TreeView no es buena base directa: genera HTML/JS para el modulo tree y contiene metodos privados dificiles de reutilizar. Ver app/Module/InteractiveTree/TreeView.php:58 y app/Module/InteractiveTree/TreeView.php:149.
- La tabla link permite construir grafos desde relaciones GEDCOM indexadas. Ver app/Schema/Migration0.php:277.
- La privacidad debe pasar por APIs como canShow(), canShowName(), childFamilies() y spouseFamilies(). Ver app/GedcomRecord.php:242 y app/Individual.php:666.

Arquitectura Recomendada
Crear un proyecto fuente separado y sincronizarlo a runtime:

D:\workspace\docker\www\improved-tree

Salida runtime:

D:\workspace\docker\www\webtrees\modules_v4\improved-tree

Estructura recomendada:

improved-tree/
module.php
AdvancedTreeModule.php
src/
    GraphBuilder.php
    GraphConfig.php
    NodePresenter.php
resources/
    views/
    tab.phtml
    page.phtml
    admin.phtml
    css/
    improved-tree.css
    js/
    improved-tree.js

Nombre interno esperado si la carpeta se llama improved-tree:

_improved-tree_

Ese nombre se usa en rutas, configuracion y hash de tabs:

#tab-_improved-tree_

Clase Principal
El modulo deberia seguir este esquema:

final class AdvancedTreeModule extends AbstractModule implements
    ModuleCustomInterface,
    ModuleTabInterface,
    ModuleChartInterface,
    ModuleConfigInterface
{
    use ModuleCustomTrait;
    use ModuleTabTrait;
    use ModuleChartTrait;
    use ModuleConfigTrait;

    public function resourcesFolder(): string
    {
        return __DIR__ . '/resources/';
    }

    public function boot(): void
    {
        View::registerNamespace($this->name(), $this->resourcesFolder() . 'views/');
    }

    public function defaultTabOrder(): int
    {
        return 0;
    }

    public function canLoadAjax(): bool
    {
        return true;
    }
}

Metodos que debe implementar o sobrescribir:

title()
description()
resourcesFolder()
boot()
tabTitle()
defaultTabOrder()
hasTabContent()
getTabContent()
chartTitle()
chartUrl()
getChartAction()
getGraphAction()
getNodeAction()
getSearchAction()
getAdminAction()
postAdminAction()

Modelo De Datos
No cargues todo el arbol en HTML inicial. La pestana debe renderizar un contenedor y cargar datos por AJAX.

Endpoint principal:

GET /module/{module}/Graph

Parametros sugeridos:

tree
xref
context=tab|chart
mode=ancestors|descendants|hourglass|complete
depth_ancestors
depth_descendants
include_spouses
include_siblings
include_step
include_private_placeholders
show_photos
show_dates
layout
limit
cursor

Respuesta JSON sugerida:

{
"root": "I1",
"nodes": [
    {
    "id": "I1",
    "type": "individual",
    "label": "Juan Perez",
    "url": "...",
    "sex": "M",
    "lifespan": "1901-1980",
    "generation": 0,
    "thumbnail": null
    }
],
"edges": [
    {
    "id": "I1-F1",
    "from": "I1",
    "to": "F1",
    "kind": "FAMS"
    }
],
"meta": {
    "truncated": false,
    "limit": 500,
    "nextCursor": null
}
}

Regla importante: no enviar GEDCOM crudo al frontend.

GraphBuilder
Para la primera version, usa APIs de dominio porque respetan mejor privacidad:

Individual::childFamilies()
Individual::spouseFamilies()
Family::spouses()
Family::children()
GedcomRecord::canShow()
GedcomRecord::canShowName()

Para modo “arbol completo” o arboles grandes, puedes optimizar leyendo la tabla link, pero despues debes convertir cada xref a registro webtrees y filtrar permisos antes de devolverlo.

Frontend
No reutilices IDs nativos como #tv_tree, #tv_tools, .tv_button. Usa prefijo propio:

satree-root
satree-toolbar
satree-canvas
satree-node
satree-edge

Render recomendado:

SVG para version inicial
Canvas/WebGL si el arbol supera cientos o miles de nodos

Funciones visuales sugeridas:

Pan y zoom
Busqueda por nombre/xref
Centrar individuo
Expandir/colapsar ramas
Filtro por ascendientes/descendientes/todo
Profundidad configurable
Mostrar/ocultar conyuges
Mostrar/ocultar hermanos
Mostrar/ocultar fotos
Mostrar/ocultar fechas/lugares
Color por sexo, rama, apellido o generacion
Minimapa
Export PNG/SVG opcional

Evita CDN salvo decision explicita. Mejor empaquetar JS/CSS dentro del modulo y servirlo con $this->assetUrl().

Configuracion Admin
Implementa ModuleConfigInterface.

Preferencias sugeridas:

default_layout
default_mode
default_ancestor_depth
default_descendant_depth
max_nodes_guest
max_nodes_member
max_nodes_admin
show_photos_default
show_dates_default
show_places_default
include_spouses_default
include_siblings_default
allow_export
enable_complete_tree_mode

Guarda con:

$this->setPreference('default_layout', $layout);

Lee con:

$this->getPreference('default_layout', 'hourglass');

Valida todos los inputs con Validator, allowlists y limites numericos. No guardes valores arbitrarios del request.

Convertirlo En Favorito
Esto no requiere hack.

1. Instalar el modulo en modules_v4/improved-tree.
2. Activarlo en Admin -> Control panel -> Modules -> All modules.
3. Ir a Admin -> Control panel -> Modules -> Tabs.
4. Mover la pestana del nuevo modulo arriba del todo.
5. Guardar.
6. Si quieres que sustituya al arbol interactivo nativo, configura el acceso del tab nativo tree como “Hide from everyone” para cada arbol.
7. No desactives globalmente el modulo tree si todavia quieres conservar su grafico o rutas en otras partes.

webtrees abre la primera pestana disponible cuando no hay hash en la URL, por eso el orden de tabs es suficiente.

Pasos De Desarrollo

1. Confirmar version local: webtrees 2.2.6.
2. Crear proyecto fuente externo, por ejemplo D:\workspace\docker\www\improved-tree.
3. Crear salida runtime D:\workspace\docker\www\webtrees\modules_v4\improved-tree.
4. Crear module.php que cargue AdvancedTreeModule.php y devuelva new AdvancedTreeModule().
5. Implementar AdvancedTreeModule con interfaces custom, tab, chart y config.
6. Registrar namespace de vistas en boot().
7. Crear tab.phtml con contenedor vacio, configuracion inicial y URLs AJAX.
8. Crear page.phtml para vista completa desde menu de graficos.
9. Crear admin.phtml para configuracion.
10. Implementar GraphBuilder con traversal limitado y control de privacidad.
11. Implementar NodePresenter para transformar registros en nodos JSON seguros.
12. Implementar getGraphAction() con validacion de tree, xref, permisos, limites y modo.
13. Implementar JS con carga incremental, pan/zoom, filtros y re-render.
14. Implementar CSS propio, sin depender de clases tv_*.
15. Activar modulo y poner su tab primero.
16. Probar como visitante, usuario autenticado, manager y admin.

Seguridad
Reglas obligatorias:

Validar tree/xref/context/mode/layout con allowlists.
Aplicar Auth::checkComponentAccess().
Aplicar Auth::checkIndividualAccess() al individuo raiz.
Filtrar cada registro con canShow() y canShowName().
No exponer GEDCOM crudo.
No exponer rutas de data/media.
Limitar nodos, profundidad y tiempo de consulta.
No permitir exportaciones anonimas si contienen datos privados.
Escapar todo HTML en vistas con helpers de webtrees.

Pruebas Minimas
Ejecutar lint PHP:

php -l modules_v4\improved-tree\module.php
php -l modules_v4\improved-tree\AdvancedTreeModule.php

Casos a probar:

Individuo sin padres ni familias.
Individuo con multiples parejas.
Familias con muchos hijos.
Relaciones adoptivas o step.
Personas vivas/privadas como visitante.
Mismo caso como miembro/admin.
Arbol grande con limite de nodos.
Endpoint Graph llamado directamente sin permisos.
Pestana AJAX desde pagina de individuo.
Hash #tab-_improved-tree_.
Movil y escritorio.
Consola del navegador sin errores.

Brief Para Otro Modelo
Construye un modulo webtrees 2.2 llamado improved-tree, instalado en modules_v4/improved-tree, sin modificar core. Debe implementar ModuleCustomInterface, ModuleTabInterface, ModuleChartInterface y
ModuleConfigInterface. Debe mostrar una nueva pestana configurable en individuos y un nuevo grafico desde el menu de charts. La visualizacion debe cargarse por AJAX desde un endpoint JSON propio, respetando privacidad
webtrees y limites de rendimiento. No reutilices TreeView nativo porque esta acoplado al modulo tree. Haz que sea favorito colocando su tab primero en la configuracion de tabs.

Fuentes

- Documentacion oficial de modulos webtrees: https://webtrees.net/download/modules
- La pagina oficial indica que los modulos de webtrees 2.2 deben ser compatibles con 2.2 y se instalan copiando una carpeta a modules_v4.
- La misma pagina lista “Interactive Tree XT” como referencia funcional para un arbol interactivo avanzado: https://webtrees.net/download/modules
- Ejemplo oficial de modulo custom: https://github.com/webtrees/example-module
- README del ejemplo oficial: https://raw.githubusercontent.com/webtrees/example-module/main/README.md