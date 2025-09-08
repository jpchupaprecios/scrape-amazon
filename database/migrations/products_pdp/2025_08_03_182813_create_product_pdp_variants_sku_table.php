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
        Schema::create('product_pdp_variants_sku', function (Blueprint $table) {
            $table->id();

            $table->string('parent_asin', 50);
            $table->index('parent_asin');

            $table->string('asin', 50)->unique();
            $table->string('title', 500)->nullable();
            $table->decimal('price', 10, 2)->nullable();
            $table->decimal('before_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();
            $table->text('image')->nullable();

            $table->foreignId('product_pdp_id')->constrained('product_pdp')->cascadeOnDelete();

            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('product_pdp_variants_sku');
    }
};
