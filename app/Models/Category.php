<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Category extends Model
{
    protected $fillable = [
        'amazon_category_id',
        'name',
        'url',
        'is_leaf',
        'parent_id'
    ];

    public function children()
    {
        return $this->hasMany(Category::class, 'parent_id');
    }

    public function parent()
    {
        return $this->belongsTo(Category::class, 'parent_id');
    }

    /**
     * Relación con productos
     */
    public function products()
    {
        return $this->hasMany(Product::class, 'category_id');
    }
}
