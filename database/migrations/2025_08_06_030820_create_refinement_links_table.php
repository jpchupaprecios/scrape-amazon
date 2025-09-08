<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('category_refinement_options', function (Blueprint $table) {
            $table->id();
            $table->foreignId('category_refinement_id')
                ->constrained('category_refinements')
                ->cascadeOnDelete();

            $table->string('name', 100);             // slug interno
            $table->string('display_name', 150);     // texto original
            $table->string('display_name_en', 150)->nullable();
            $table->string('display_name_es', 150)->nullable();

            $table->string('amazon_url', 1500);      // URL de Amazon
            $table->string('amazon_key', 255);       // clave en querystring

            $table->enum('type', ['discrete','range'])
                ->default('discrete');

            $table->decimal('min_value', 10, 2)->nullable();
            $table->decimal('max_value', 10, 2)->nullable();
            $table->string('unit', 20)->nullable();  // e.g. "h", "$", "in"

            $table->unsignedSmallInteger('position')->default(0);

            $table->timestamps();

            $table->unique(
                ['category_refinement_id','amazon_key'],
                'cat_ref_opt_catid_amzkey_unique'
            );
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('category_refinement_options');
    }
};
