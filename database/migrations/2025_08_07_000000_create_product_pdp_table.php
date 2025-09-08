<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        // 1) PRODUCT PDP (padre)
        Schema::create('product_pdp', function (Blueprint $table) {
            $table->id();

            $table->string('asin', 50)->unique();
            $table->string('title', 500);
            $table->decimal('price', 10, 2);
            $table->text('image');

            $table->string('brand', 255)->nullable();
            $table->boolean('prime')->default(false);

            $table->decimal('before_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();

            // rating 0–5 con un decimal
            $table->decimal('rating', 3, 1)->nullable();
            $table->unsignedInteger('score')->nullable();

            $table->unsignedInteger('page')->default(1);

            // categoría opcional; si se borra la categoría, no borra productos
            $table->foreignId('category_id')
                ->nullable()
                ->constrained('categories')
                ->nullOnDelete();

            $table->index(['category_id', 'page']);

            $table->timestamps();
        });

        // 2) HTML 1–1
        Schema::create('product_pdp_html', function (Blueprint $table) {
            $table->id();
            $table->longText('html');
            $table->foreignId('product_pdp_id')
                ->unique()
                ->constrained('product_pdp')
                ->cascadeOnDelete();
            $table->timestamps();
        });

        // 3) FEATURES (propiedades)
        Schema::create('product_pdp_features', function (Blueprint $table) {
            $table->id();

            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();

            $table->string('name', 255);
            $table->string('display_name', 150);
            $table->string('display_name_en', 150)->nullable();
            $table->string('display_name_es', 150)->nullable();
            $table->longText('value');

            $table->unsignedSmallInteger('position')->default(0);
            $table->enum('type', ['discrete','range'])->default('discrete');

            $table->unique(['product_pdp_id', 'name']); // <- se reemplaza más abajo

            $table->timestamps();
        });

        // 4) THUMBS a nivel PDP
        Schema::create('product_pdp_thumbs', function (Blueprint $table) {
            $table->id();
            $table->string('src', 500);
            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();
            $table->unique(['product_pdp_id', 'src']); // evitar repetidos por producto
            $table->timestamps();
        });

        // 5) VARIANTS
        Schema::create('product_pdp_variants', function (Blueprint $table) {
            $table->id();
            $table->enum('type', ['image','dropdown','button'])->default('button');
            $table->string('title', 500)->nullable();
            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();
            $table->timestamps();
        });

        Schema::create('product_pdp_variant_options', function (Blueprint $table) {
            $table->id();
            $table->string('asin', 50)->unique();
            $table->foreignId('product_pdp_variant_id')
                ->constrained('product_pdp_variants')
                ->cascadeOnDelete();
            $table->string('title', 255)->nullable();
            $table->unsignedSmallInteger('position')->default(0);
            $table->text('thumbnail')->nullable();
            $table->decimal('extra_price', 10, 2)->nullable();
            $table->timestamps();
        });

        // 6) RELATED
        Schema::create('product_pdp_related_products', function (Blueprint $table) {
            $table->id();

            $table->string('asin', 50);
            $table->index('asin');

            $table->string('title', 500)->nullable();
            $table->boolean('prime')->default(false);

            $table->decimal('price', 10, 2)->nullable();
            $table->decimal('before_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();

            $table->decimal('rating', 3, 1)->nullable();
            $table->unsignedInteger('score')->nullable();
            $table->text('image')->nullable();

            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();

            // el mismo ASIN puede repetir entre PDPs distintos, pero no dentro del mismo PDP
            $table->unique(['product_pdp_id', 'asin']);

            $table->timestamps();
        });

        // 7) OFFERS
        Schema::create('product_pdp_offers', function (Blueprint $table) {
            $table->id();

            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();

            $table->enum('condition', [
                'new','refurbished',
                'used','used_like_new','used_very_good','used_good','used_acceptable'
            ])->index();

            $table->string('condition_label', 150)->nullable();

            $table->decimal('price', 10, 2);
            $table->decimal('base_price', 10, 2)->nullable();
            $table->decimal('shipping_price', 10, 2)->nullable();

            $table->char('currency', 3)->default('USD');
            $table->boolean('is_pinned')->default(false);

            $table->timestamps();
            $table->index(['product_pdp_id', 'price']);
        });

        // 8) FEATURE GROUPS
        Schema::create('product_pdp_feature_groups', function (Blueprint $table) {
            $table->id();

            $table->foreignId('product_pdp_id')
                ->constrained('product_pdp')
                ->cascadeOnDelete();

            $table->string('title', 255);
            $table->string('slug', 100)->nullable();
            $table->unsignedSmallInteger('position')->default(0);
            $table->string('locale', 10)->nullable(); // ej: es_US, en_US

            $table->timestamps();
            $table->unique(['product_pdp_id','title']);
        });

        /**
         * ==== Ajustes en product_pdp_features (en 3 pasos) ====
         * Paso A: índice standalone para la FK
         * Paso B: agregar columna y FK del grupo
         * Paso C: reemplazar unique viejo + columnas extra + índices
         */

        // Paso A) índice para que la FK no dependa del unique viejo
        Schema::table('product_pdp_features', function (Blueprint $table) {
            $table->index('product_pdp_id', 'pdpfeat_product_id_idx');
        });

        // Paso B) agregar columna y FK del grupo (¡antes de usarla!)
        Schema::table('product_pdp_features', function (Blueprint $table) {
            $table->foreignId('product_pdp_feature_group_id')
                ->nullable()
                ->after('product_pdp_id')
                ->constrained('product_pdp_feature_groups')
                ->nullOnDelete();
        });

        // Paso C) dropear unique viejo, extender enum, nuevo unique + columnas e índices
        Schema::table('product_pdp_features', function (Blueprint $table) {
            // dropear el índice único existente (nombre por convención de Laravel)
            $table->dropUnique('product_pdp_features_product_pdp_id_name_unique');

            // columnas nuevas
            $table->string('raw_name', 255)->nullable()->after('name');
            $table->longText('raw_value')->nullable()->after('value');
            $table->decimal('value_number', 14, 4)->nullable();
            $table->decimal('value_min', 14, 4)->nullable();
            $table->decimal('value_max', 14, 4)->nullable();
            $table->string('unit', 32)->nullable();
            $table->json('value_json')->nullable();
            $table->string('locale', 10)->nullable();
            $table->string('source', 50)->nullable();

            // extender enum (requiere doctrine/dbal para ->change())
            $table->enum('type', ['discrete','range','number','boolean'])->change();

            // nuevo unique con el grupo
            $table->unique(
                ['product_pdp_id','name','product_pdp_feature_group_id'],
                'pdpfeat_product_name_group_unique'
            );

            // índices de performance
            $table->index(['product_pdp_id','product_pdp_feature_group_id'], 'pdpfeat_prod_group_idx');
            $table->index('name', 'pdpfeat_name_idx');
            $table->index('value_number', 'pdpfeat_value_number_idx');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('product_pdp_variant_options');
        Schema::dropIfExists('product_pdp_variants');
        Schema::dropIfExists('product_pdp_thumbs');
        Schema::dropIfExists('product_pdp_features');
        Schema::dropIfExists('product_pdp_feature_groups');
        Schema::dropIfExists('product_pdp_html');
        Schema::dropIfExists('product_pdp_related_products');
        Schema::dropIfExists('product_pdp_offers');
        Schema::dropIfExists('product_pdp');
    }
};
