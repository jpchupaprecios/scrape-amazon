<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\Http;
use App\Models\Category;

class FetchCategories extends Command
{
    /**
     * El nombre y la firma del comando.
     *
     * @var string
     */
    protected $signature = 'categories:fetch {--parent_id=}';

    /**
     * La descripción del comando.
     *
     * @var string
     */
    protected $description = 'Descarga todas las categorías desde Rainforest API y las guarda en la base de datos';

    private string $apiKey = 'CF5C68D3755C4E7E85A39943C36BB0CD';
    private string $domain = 'amazon.com';
    private string $baseUrl = 'https://api.rainforestapi.com/categories';

    /**
     * Ejecutar el comando.
     */
    public function handle()
    {
        $this->info("Iniciando descarga de categorías...");
        $this->fetchCategories();
        $this->info("✅ Categorías descargadas correctamente.");
    }

    /**
     * Función recursiva para obtener categorías
     */
    private function fetchCategories($parentId = null, $dbParentId = null)
    {
        $params = [
            'api_key' => $this->apiKey,
            'domain' => $this->domain,
            'type' => 'standard'
        ];

        if ($parentId) {
            $params['parent_id'] = $parentId; // ✅ clave correcta
        }

        $response = Http::timeout(60)->get($this->baseUrl, $params);
        $data = $response->json();

        if (!isset($data['categories'])) {
            return;
        }

        foreach ($data['categories'] as $cat) {
            // Evitar duplicados
            $existing = Category::where('amazon_category_id', $cat['id'])->first();

            if ($existing) {
                $dbId = $existing->id;
            } else {
                $newCategory = Category::create([
                    'amazon_category_id' => $cat['id'],
                    'name' => $cat['name'] ?? '',
                    'url' => $cat['link'] ?? '',
                    'is_leaf' => $cat['is_leaf'] ?? false,
                    'parent_id' => $dbParentId
                ]);
                $dbId = $newCategory->id;
            }

            $this->info("Procesando: {$cat['name']} (ID: {$cat['id']})");

            // ✅ Si tiene hijos, volver a llamar recursivamente
            if (!empty($cat['has_children']) && $cat['has_children'] === true) {
                usleep(200000); // 0.2 segundos para respetar rate limit
                $this->fetchCategories($cat['id'], $dbId);
            }
        }
    }
}
