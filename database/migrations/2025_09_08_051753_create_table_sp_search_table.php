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
        Schema::create('table_sp_search', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->string('asin', 50)->unique();
            $table->string('title', 500)->nullable();
            $table->string('brand', 255)->nullable();
            $table->decimal('price', 10, 2)->nullable();
            $table->decimal('before_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();
            $table->decimal('rating', 3, 1)->nullable();
            $table->integer('score')->nullable();
            $table->integer('page')->default(1);
            $table->text('image')->nullable();
            $table->text('url')->nullable();


            // Nueva relación con categories
            $table->foreignId('category_id')
                ->nullable()
                ->constrained('categories')
                ->cascadeOnDelete();

            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('table_sp_search');
    }
};
