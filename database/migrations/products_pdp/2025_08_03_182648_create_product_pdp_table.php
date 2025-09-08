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
        Schema::create('product_pdp', function (Blueprint $table) {
            $table->id();

            $table->string('asin', 50)->unique();
            $table->string('title', 500)->nullable();
            $table->string('brand', 255)->nullable();
            $table->decimal('price', 10, 2)->nullable();
            $table->decimal('before_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();
            $table->decimal('rating', 3, 1)->nullable();
            $table->integer('score')->nullable();
            $table->text('image')->nullable();
            $table->text('url')->nullable();

            $table->integer('page')->default(1);

            $table->foreignId('category_id')->nullable()
                ->constrained('categories')
                ->nullOnDelete();

            $table->index(['category_id', 'page']);

            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('product_pdp');
    }
};
