<?php

namespace App\Http\Controllers;

use App\Models\Category;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;

class CategoryScrapperFromRFController extends Controller
{
    private string $apiKey = 'CF5C68D3755C4E7E85A39943C36BB0CD';
    private string $domain = 'amazon.com';
    private string $baseUrl = 'https://api.rainforestapi.com/categories';

    public function index(Request $request)
    {
        $this->fetchCategories();

        return response()->json([
            'message' => 'Categorías descargadas y guardadas en la base de datos.'
        ]);
    }

    private function fetchCategories($parentId = null, $dbParentId = null)
    {
        $params = [
            'api_key' => $this->apiKey,
            'domain' => $this->domain,
            'type' => 'standard'
        ];

        if ($parentId) {
            $params['category_id'] = $parentId;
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
                continue;
            }

            $newCategory = Category::create([
                'amazon_category_id' => $cat['id'],
                'name' => $cat['name'] ?? '',
                'url' => $cat['link'] ?? '',
                'is_leaf' => $cat['is_leaf'] ?? false,
                'parent_id' => $dbParentId
            ]);

            // Solo seguir si tiene subcategorías
            if (!empty($cat['has_children']) || ($cat['is_leaf'] ?? false) === false) {
                usleep(200000); // 0.2s para respetar rate limit
                $this->fetchCategories($cat['id'], $newCategory->id);
            }
        }
    }
}
