<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Product extends Model
{

    protected $table = 'product_search';
    protected $fillable = [
        'asin',
        'title',
        'brand',
        'price',
        'before_price',
        'shipping_price',
        'rating',
        'score',
        'image',
        'url',
        'category_id'
    ];

    /**
     * Relación con la categoría
     */
    public function category()
    {
        return $this->belongsTo(Category::class, 'category_id');
    }
}
