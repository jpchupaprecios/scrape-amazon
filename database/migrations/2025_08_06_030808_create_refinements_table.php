<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('category_refinements', function (Blueprint $table) {
            $table->id();

            // en vez de foreignId()->constrained(), definimos la FK “a mano”
            $table->unsignedBigInteger('category_id');
            $table->foreign('category_id', 'fk_cat_ref_category')  // <— nombre corto y único
            ->references('id')
                ->on('categories')
                ->onDelete('cascade');

            $table->string('name', 100);
            $table->string('display_name', 150);
            $table->string('display_name_en', 150)->nullable();
            $table->string('display_name_es', 150)->nullable();

            $table->unsignedSmallInteger('position')->default(0);

            $table->timestamps();

            $table->unique(['category_id','name']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('refinements');
    }
};
