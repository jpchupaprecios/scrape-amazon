<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::create('product_pdp_variant_thumbs', function (Blueprint $table) {
            $table->id();
            $table->string('src', 300);
            $table->foreignId('product_pdp_variant_sku_id')
                ->constrained('product_pdp_variants_sku')
                ->cascadeOnDelete();
            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('product_pdp_variant_thumbs');
    }
};
